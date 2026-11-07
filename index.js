/**
 * Host half of dsh-tongji-points.
 *
 * Queries the Tongji AI platform (agi.tongji.edu.cn) points wallet for the
 * signed-in user. The console API (`/api/v1`) is protected by the browser
 * session JWT, not by the `sk-...` inference key, so the token is stored
 * write-only in the DSH credential store and never returned to the client.
 *
 * Endpoints used:
 *   GET /api/v1/billing/overview          -> tokens_per_point and wallet hints
 *   GET /api/v1/my-coding-plans           -> the user's plan subscriptions
 *   GET /api/v1/my-coding-plans/{id}/usage -> points_included / used / remaining / next_reset_at
 */

const DEFAULT_BASE_URL = 'https://agi.tongji.edu.cn'
const DEFAULT_API_PREFIX = '/api/v1'
const DEFAULT_WEEKLY_POINTS = 1000
const DEFAULT_TOKENS_PER_POINT = 100000
const DEFAULT_TOKEN_REF = 'TONGJI_SESSION_TOKEN'
const CACHE_TTL_MS = 60_000
const REQUEST_TIMEOUT_MS = 15_000
const MAX_BODY_BYTES = 16 * 1024

class ApiError extends Error {
  constructor(code, message, status = 0) {
    super(message)
    this.name = 'ApiError'
    this.code = code
    this.status = status
  }
}

function positiveNumber(value, fallback) {
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) && n > 0 ? n : fallback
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

function pickPlan(plans, nowMs) {
  const active = plans.filter(plan => isActivePlan(plan, nowMs))
  if (active.length === 0) return undefined
  const pointsPlans = active.filter(plan => (planIncludedPoints(plan) ?? 0) > 0)
  const pool = pointsPlans.length > 0 ? pointsPlans : active
  return pool
    .slice()
    .sort((a, b) => (planIncludedPoints(b) ?? 0) - (planIncludedPoints(a) ?? 0) || Number(b.id ?? 0) - Number(a.id ?? 0))[0]
}

/** Accept ISO strings, epoch milliseconds and epoch seconds. */
function normalizeTimestamp(value) {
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

async function readJsonBody(req) {
  let size = 0
  const chunks = []
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) throw new ApiError('invalid', 'request body too large', 413)
    chunks.push(chunk)
  }
  const text = Buffer.concat(chunks).toString('utf8').trim()
  if (text === '') return {}
  try {
    return JSON.parse(text)
  } catch {
    throw new ApiError('invalid', 'request body is not valid JSON', 400)
  }
}

function sameOriginRequest(req) {
  const host = req.headers.host
  if (typeof host !== 'string' || host === '') return false
  if (req.headers['sec-fetch-site'] === 'cross-site') return false
  const origin = req.headers.origin
  if (typeof origin !== 'string' || origin === '') return true
  try {
    return new URL(origin).host === host
  } catch {
    return false
  }
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  })
  res.end(body)
}

export const name = 'tongji-points'
export const inject = ['webServer']

export function apply(ctx, config = {}) {
  const baseUrl = String(config.baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '')
  const apiPrefix = `/${String(config.apiPrefix || DEFAULT_API_PREFIX).replace(/^\/+|\/+$/g, '')}`
  const weeklyPoints = positiveNumber(config.weeklyPoints, DEFAULT_WEEKLY_POINTS)
  const configuredTokensPerPoint = positiveNumber(config.tokensPerPoint, DEFAULT_TOKENS_PER_POINT)
  const tokenRef = String(config.tokenRef || DEFAULT_TOKEN_REF)
  const plainToken = typeof config.token === 'string' && config.token.trim() !== '' ? config.token.trim() : ''
  const routePath = String(config.routePath || '/plugins/tongji-points/api').replace(/\/+$/, '')

  const credentials = ctx.get('credentials')
  let cache = { at: 0, value: undefined }
  let inflight = undefined

  async function resolveToken() {
    if (credentials) {
      try {
        const hit = await credentials.resolve(tokenRef)
        if (hit && typeof hit.value === 'string' && hit.value !== '') return hit.value
      } catch {
        // A broken credential store must not hide the plaintext/env fallbacks.
      }
    }
    if (plainToken !== '') return plainToken
    const ambient = process.env[tokenRef]
    if (typeof ambient === 'string' && ambient.trim() !== '') return ambient.trim()
    return undefined
  }

  async function requestJson(path, token) {
    const url = `${baseUrl}${apiPrefix}${path}`
    let response
    try {
      response = await fetch(url, {
        headers: {
          authorization: `Bearer ${token}`,
          accept: 'application/json',
        },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
    } catch (error) {
      const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError'
      throw new ApiError('network', timedOut ? '请求同济平台超时' : `无法连接同济平台：${error?.message ?? error}`)
    }
    const text = await response.text()
    let payload
    try {
      payload = text === '' ? null : JSON.parse(text)
    } catch {
      payload = null
    }
    if (response.status === 401 || response.status === 403) {
      throw new ApiError('unauthorized', '登录令牌无效或已过期，请重新获取', response.status)
    }
    if (!response.ok) {
      const message = payload?.message || payload?.error || `HTTP ${response.status}`
      throw new ApiError('http', message, response.status)
    }
    if (payload && typeof payload.code === 'number' && payload.code !== 200) {
      if (payload.code === 401 || payload.code === 403) {
        throw new ApiError('unauthorized', payload.message || '登录令牌无效或已过期', response.status)
      }
      throw new ApiError('api', payload.message || payload.error || `接口返回 ${payload.code}`, response.status)
    }
    return payload && Object.hasOwn(payload, 'data') ? payload.data : payload
  }

  async function query(token) {
    const nowMs = Date.now()
    let overview
    try {
      overview = await requestJson('/billing/overview', token)
    } catch (error) {
      if (error.code === 'unauthorized') throw error
      overview = undefined
    }

    let listPayload
    try {
      listPayload = await requestJson('/my-coding-plans?page=1&page_size=50', token)
    } catch (error) {
      if (error.code === 'unauthorized') throw error
      if (error.status === 404) {
        throw new ApiError('unsupported', '当前平台未提供套餐积分接口', 404)
      }
      throw error
    }

    const plans = Array.isArray(listPayload)
      ? listPayload
      : (Array.isArray(listPayload?.list) ? listPayload.list : (Array.isArray(listPayload?.items) ? listPayload.items : []))
    const plan = pickPlan(plans, nowMs)
    if (!plan) {
      throw new ApiError('no-plan', '未找到有效的积分套餐，请先在平台开通或续订套餐')
    }

    const planId = plan.id ?? plan.plan_id ?? plan.user_plan_id
    if (planId === undefined || planId === null) {
      throw new ApiError('shape', '套餐数据缺少标识，无法查询用量')
    }

    let usage
    try {
      usage = await requestJson(`/my-coding-plans/${encodeURIComponent(String(planId))}/usage`, token)
    } catch (error) {
      if (error.code === 'unauthorized') throw error
      usage = undefined
    }
    if (!usage || typeof usage !== 'object') {
      usage = plan
    }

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
      throw new ApiError('shape', '套餐用量响应中缺少积分字段')
    }

    const cycle = usage.points_reset_cycle || plan.plan?.points_reset_cycle || overview?.plan?.reset_cycle || 'week'
    const serverReset = normalizeTimestamp(
      usage.next_reset_at ?? plan.next_reset_at ?? plan.plan?.next_reset_at ?? overview?.plan?.next_reset_at,
    )
    const resetAt = serverReset ?? nextWeeklyReset(nowMs)

    const tokensPerPoint = firstNumber(overview?.tokens_per_point, configuredTokensPerPoint) ?? configuredTokensPerPoint

    return {
      ok: true,
      configured: true,
      platform: 'tongji',
      source: 'server',
      planName: plan.plan?.name || plan.plan_name || plan.name || '同济 AI 积分套餐',
      billingMode: usage.billing_mode || plan.billing_mode || 'points',
      unit: 'points',
      included,
      used: resolvedUsed ?? 0,
      remaining: Math.max(0, resolvedRemaining),
      cycle,
      resetAt,
      nextResetAt: resetAt,
      tokensPerPoint,
      fetchedAt: Date.now(),
    }
  }

  async function loadState(force) {
    if (!force && cache.value !== undefined && Date.now() - cache.at < CACHE_TTL_MS) return cache.value
    if (inflight) return inflight
    inflight = (async () => {
      const token = await resolveToken()
      if (!token) {
        const value = {
          ok: false,
          code: 'unconfigured',
          configured: false,
          message: '尚未配置同济平台登录令牌',
          weeklyPoints,
          resetAt: nextWeeklyReset(),
        }
        cache = { at: Date.now(), value }
        return value
      }
      try {
        const value = await query(token)
        cache = { at: Date.now(), value }
        return value
      } catch (error) {
        const value = {
          ok: false,
          code: error instanceof ApiError ? error.code : 'internal',
          configured: true,
          message: error?.message ? String(error.message) : String(error),
          status: error instanceof ApiError ? error.status : 0,
          weeklyPoints,
          resetAt: nextWeeklyReset(),
        }
        cache = { at: Date.now(), value }
        return value
      } finally {
        inflight = undefined
      }
    })()
    return inflight
  }

  async function handle(req, res) {
    if (!sameOriginRequest(req)) {
      sendJson(res, 403, { ok: false, code: 'forbidden', message: 'forbidden' })
      return
    }
    const url = new URL(req.url ?? '/', 'http://localhost')
    const suffix = url.pathname.startsWith(routePath) ? url.pathname.slice(routePath.length) : ''
    const method = req.method ?? 'GET'

    try {
      if (suffix === '/state' && method === 'GET') {
        sendJson(res, 200, await loadState(false))
        return
      }
      if (suffix === '/refresh' && method === 'POST') {
        sendJson(res, 200, await loadState(true))
        return
      }
      if (suffix === '/token' && method === 'POST') {
        const body = await readJsonBody(req)
        const token = typeof body.token === 'string' ? body.token.trim() : ''
        if (token.length < 16 || token.length > 8192 || /\s/.test(token)) {
          sendJson(res, 200, { ok: false, code: 'invalid', message: '令牌格式不正确' })
          return
        }
        if (!credentials) {
          sendJson(res, 200, { ok: false, code: 'unsupported', message: '当前环境没有可用的凭据存储' })
          return
        }
        await credentials.set(tokenRef, token)
        cache = { at: 0, value: undefined }
        const state = await loadState(true)
        sendJson(res, 200, { ...state, saved: true })
        return
      }
      if (suffix === '/token' && method === 'DELETE') {
        if (credentials) await credentials.unset(tokenRef)
        cache = { at: 0, value: undefined }
        sendJson(res, 200, await loadState(true))
        return
      }
      sendJson(res, 404, { ok: false, code: 'not-found', message: 'not found' })
    } catch (error) {
      sendJson(res, 200, {
        ok: false,
        code: error instanceof ApiError ? error.code : 'internal',
        message: error?.message ? String(error.message) : String(error),
      })
    }
  }

  ctx.effect(
    () => ctx.webServer.register({ kind: 'prefix', path: routePath, handler: handle }),
    'tongji-points: api route',
  )
}
