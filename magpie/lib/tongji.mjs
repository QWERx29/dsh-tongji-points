/**
 * Reading the Tongji AI platform (agi.tongji.edu.cn) points wallet.
 *
 * The console API (`/api/v1`) is protected by the browser-session JWT, not by
 * the `sk-...` inference key. Endpoints used:
 *
 *   GET /api/v1/billing/overview            -> tokens_per_point and wallet hints
 *   GET /api/v1/my-coding-plans             -> the user's plan subscriptions
 *   GET /api/v1/my-coding-plans/{id}/usage  -> points_included / used / remaining / next_reset_at
 *
 * This module is shared by the plugin and its tests, and imports nothing.
 */

const DEFAULT_WEEKLY_POINTS = 1000
const DEFAULT_TOKENS_PER_POINT = 100000
const REQUEST_TIMEOUT_MS = 15_000

export class PointsError extends Error {
  constructor(code, message, status = 0) {
    super(message)
    this.name = 'PointsError'
    this.code = code
    this.status = status
  }
}

function finiteNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value)
    return Number.isFinite(n) ? n : undefined
  }
  return undefined
}

function firstNumber(...values) {
  for (const value of values) {
    const n = finiteNumber(value)
    if (n !== undefined) return n
  }
  return undefined
}

/** Next Monday 18:00 Asia/Shanghai (10:00 UTC), as an ISO string. */
export function nextWeeklyReset(nowMs = Date.now()) {
  const now = new Date(nowMs)
  const daysUntilMonday = (1 - now.getUTCDay() + 7) % 7
  let candidate = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate() + daysUntilMonday,
    10, 0, 0, 0,
  )
  if (candidate <= nowMs) candidate += 7 * 24 * 60 * 60 * 1000
  return new Date(candidate).toISOString()
}

/** Accept ISO strings, epoch milliseconds and epoch seconds. */
export function normalizeTimestamp(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return new Date(value < 1e12 ? value * 1000 : value).toISOString()
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const text = value.trim()
    if (/^\d+$/.test(text)) {
      const n = Number(text)
      return new Date(n < 1e12 ? n * 1000 : n).toISOString()
    }
    const at = Date.parse(text)
    if (Number.isFinite(at)) return new Date(at).toISOString()
  }
  return undefined
}

function isActivePlan(plan, nowMs) {
  if (!plan || typeof plan !== 'object') return false
  const status = plan.status
  if (status !== undefined && status !== null && status !== 'active') return false
  const expires = normalizeTimestamp(plan.expires_at)
  if (expires !== undefined && Date.parse(expires) <= nowMs) return false
  return true
}

function planIncludedPoints(plan) {
  return firstNumber(
    plan?.points_included,
    plan?.included_points,
    plan?.plan?.included_points,
    plan?.plan?.points_included,
  )
}

export function pickPlan(plans, nowMs = Date.now()) {
  const active = plans.filter(plan => isActivePlan(plan, nowMs))
  if (active.length === 0) return undefined
  const pointsPlans = active.filter(plan => (planIncludedPoints(plan) ?? 0) > 0)
  const pool = pointsPlans.length > 0 ? pointsPlans : active
  return pool
    .slice()
    .sort((a, b) => (planIncludedPoints(b) ?? 0) - (planIncludedPoints(a) ?? 0) || Number(b.id ?? 0) - Number(a.id ?? 0))[0]
}

export function createPointsClient({
  baseUrl,
  apiPrefix = '/api/v1',
  fetchImpl,
  timeoutMs = REQUEST_TIMEOUT_MS,
} = {}) {
  if (!baseUrl) throw new Error('createPointsClient needs baseUrl')
  const root = String(baseUrl).replace(/\/+$/, '')
  const prefix = `/${String(apiPrefix).replace(/^\/+|\/+$/g, '')}`
  const doFetch = fetchImpl ?? fetch

  async function requestJson(path, token, signal) {
    const url = `${root}${prefix}${path}`
    const timeout = AbortSignal.timeout(timeoutMs)
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout
    const headers = { accept: 'application/json' }
    if (token) headers.authorization = `Bearer ${token}`

    let response
    try {
      response = await doFetch(url, { headers, signal: combined })
    } catch (error) {
      if (signal?.aborted) throw new PointsError('aborted', '请求已取消')
      const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError'
      throw new PointsError('network', timedOut ? '请求同济平台超时' : `无法连接同济平台：${error?.message ?? error}`)
    }

    const text = await response.text()
    let payload
    try {
      payload = text === '' ? null : JSON.parse(text)
    } catch {
      payload = null
    }
    if (response.status === 401 || response.status === 403) {
      throw new PointsError('unauthorized', '登录令牌无效或已过期，请重新获取', response.status)
    }
    if (!response.ok) {
      const message = payload?.message || payload?.error || `HTTP ${response.status}`
      throw new PointsError('http', message, response.status)
    }
    if (payload && typeof payload.code === 'number' && payload.code !== 200) {
      if (payload.code === 401 || payload.code === 403) {
        throw new PointsError('unauthorized', payload.message || '登录令牌无效或已过期', response.status)
      }
      throw new PointsError('api', payload.message || payload.error || `接口返回 ${payload.code}`, response.status)
    }
    return payload && Object.hasOwn(payload, 'data') ? payload.data : payload
  }

  /**
   * Read the active plan's points window.
   *
   * Returns `{ planName, planExpiresAt, included, used, remaining, resetAt,
   * cycle, billingMode, tokensPerPoint, fetchedAt }`. Throws PointsError.
   */
  async function readPoints(token, { weeklyPoints = DEFAULT_WEEKLY_POINTS, tokensPerPoint = DEFAULT_TOKENS_PER_POINT, signal } = {}) {
    const nowMs = Date.now()
    let overview
    try {
      overview = await requestJson('/billing/overview', token, signal)
    } catch (error) {
      if (error.code === 'unauthorized' || error.code === 'aborted') throw error
      overview = undefined
    }

    let listPayload
    try {
      listPayload = await requestJson('/my-coding-plans?page=1&page_size=50', token, signal)
    } catch (error) {
      if (error.code === 'unauthorized' || error.code === 'aborted') throw error
      if (error.status === 404) {
        throw new PointsError('unsupported', '当前平台未提供套餐积分接口', 404)
      }
      throw error
    }

    const plans = Array.isArray(listPayload)
      ? listPayload
      : (Array.isArray(listPayload?.list) ? listPayload.list : (Array.isArray(listPayload?.items) ? listPayload.items : []))
    const plan = pickPlan(plans, nowMs)
    if (!plan) {
      throw new PointsError('no-plan', '未找到有效的积分套餐，请先在平台开通或续订套餐')
    }

    const planId = plan.id ?? plan.plan_id ?? plan.user_plan_id
    if (planId === undefined || planId === null) {
      throw new PointsError('shape', '套餐数据缺少标识，无法查询用量')
    }

    let usage
    try {
      usage = await requestJson(`/my-coding-plans/${encodeURIComponent(String(planId))}/usage`, token, signal)
    } catch (error) {
      if (error.code === 'unauthorized' || error.code === 'aborted') throw error
      usage = undefined
    }
    if (!usage || typeof usage !== 'object') usage = plan

    const included = firstNumber(
      usage.points_included,
      usage.included_points,
      planIncludedPoints(plan),
      overview?.plan?.included_points,
      overview?.points_included,
      overview?.included_points,
      weeklyPoints,
    )
    const used = firstNumber(
      usage.points_period_used,
      usage.points_used,
      usage.used_points,
      overview?.plan?.period_used,
      overview?.points_period_used,
      overview?.points_used,
    )
    const remaining = firstNumber(
      usage.points_period_remaining,
      usage.points_remaining,
      usage.remaining_points,
      overview?.plan?.period_remaining,
      overview?.total_available,
      overview?.points_period_remaining,
      overview?.points_remaining,
      overview?.points_balance,
      overview?.wallet_points,
    )

    const resolvedUsed = used ?? (remaining !== undefined && included !== undefined ? Math.max(0, included - remaining) : undefined)
    const resolvedRemaining = remaining ?? (included !== undefined && resolvedUsed !== undefined ? Math.max(0, included - resolvedUsed) : undefined)
    if (resolvedRemaining === undefined || included === undefined) {
      throw new PointsError('shape', '套餐用量响应中缺少积分字段')
    }

    const cycle = usage.points_reset_cycle || plan.plan?.points_reset_cycle || overview?.plan?.reset_cycle || 'week'
    const serverReset = normalizeTimestamp(
      usage.next_reset_at ?? plan.next_reset_at ?? plan.plan?.next_reset_at ?? overview?.plan?.next_reset_at,
    )
    const resetAt = serverReset ?? nextWeeklyReset(nowMs)

    return {
      planName: plan.plan?.name || plan.plan_name || plan.name || '同济 AI 积分套餐',
      planExpiresAt: normalizeTimestamp(plan.expires_at ?? plan.plan?.expires_at),
      included,
      used: resolvedUsed ?? 0,
      remaining: Math.max(0, resolvedRemaining),
      cycle,
      resetAt,
      billingMode: usage.billing_mode || plan.billing_mode || 'points',
      tokensPerPoint: firstNumber(overview?.tokens_per_point, tokensPerPoint) ?? tokensPerPoint,
      fetchedAt: Date.now(),
    }
  }

  return { readPoints }
}
