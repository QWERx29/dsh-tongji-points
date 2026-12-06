/**
 * Host half of dsh-tongji-points.
 *
 * Queries the Tongji AI platform (agi.tongji.edu.cn) points wallet for the
 * signed-in user. The console API (`/api/v1`) is protected by the browser
 * session JWT, not by the `sk-...` inference key.
 *
 * The JWT is short-lived. Two credential modes are supported:
 *
 *   1. Account mode (recommended): the Tongji unified identity (IAM) account is
 *      stored in the local DSH credential store. When the JWT is missing or
 *      expired, the host walks the same OAuth2 flow as the browser
 *      (sso/discover -> IAM authorize -> password form -> /sso/callback?token=)
 *      and renews the JWT automatically. Accounts that trigger IAM enhanced
 *      authentication (SMS) get a code prompt in the panel.
 *   2. Manual token mode: the old behaviour — paste an access_token. It is kept
 *      write-only in the DSH credential store and never returned to the client.
 *
 * Endpoints used:
 *   GET /api/v1/billing/overview          -> tokens_per_point and wallet hints
 *   GET /api/v1/my-coding-plans           -> the user's plan subscriptions
 *   GET /api/v1/my-coding-plans/{id}/usage -> points_included / used / remaining / next_reset_at
 *   GET /api/v1/auth/sso/discover         -> the IAM authorize URL (account mode)
 */

import { Agent, request as httpsRequest } from 'node:https'

const DEFAULT_BASE_URL = 'https://agi.tongji.edu.cn'
const DEFAULT_API_PREFIX = '/api/v1'
const DEFAULT_WEEKLY_POINTS = 1000
const DEFAULT_TOKENS_PER_POINT = 100000
const DEFAULT_TOKEN_REF = 'TONGJI_SESSION_TOKEN'
const ACCOUNT_KEY = 'tongji-points/account'
const CACHE_TTL_MS = 60_000
const REQUEST_TIMEOUT_MS = 15_000
const MAX_BODY_BYTES = 16 * 1024

const SSO_DOMAIN = 'tongji'
const SSO_CALLBACK_PATH = '/sso/callback'
const IAM_ORIGIN = 'https://iam.tongji.edu.cn'
const IAM_ENTITY_ID = 'SYS20260057'
const IAM_LOGIN_FIELD_CHECKCODE = '请输入验证码'
const SMS_CURRENT_AUTH = 'urn_oasis_names_tc_SAML_2.0_ac_classes_SMSUsernamePassword'
const SMS_CHALLENGE_TTL = 170_000
const LOGIN_COOLDOWN_MS = 60_000
const MAX_SSO_HOPS = 10
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36'

class ApiError extends Error {
  constructor(code, message, status = 0) {
    super(message)
    this.name = 'ApiError'
    this.code = code
    this.status = status
  }
}

/** A login stopped at IAM's SMS step; the caller must ask the user for a code. */
class SmsChallengePending extends Error {
  constructor(challenge) {
    super('需要短信验证码')
    this.name = 'SmsChallengePending'
    this.challenge = challenge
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

function decodeEntities(value) {
  return value.replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"')
}

function pick(html, pattern) {
  const match = pattern.exec(html)
  return match ? decodeEntities(match[1]) : undefined
}

/**
 * IAM keeps the form action, authnLcKey and spAuthChainCode in three different
 * places. The hidden spAuthChainCode input is empty; the real value is written
 * by an inline script. Missing any of them makes IAM silently answer
 * "无登录认证用户信息".
 */
function readLoginForm(html) {
  return {
    action: pick(html, /id="authen1Form"[\s\S]*?action=['"]([^'"]+)['"]/),
    authnLcKey: pick(html, /name=["']authnLcKey["'][^>]*value=['"]([^'"]+)['"]/),
    chainCode: pick(html, /\$\("#spAuthChainCode1"\)\.val\(['"]([^'"]+)['"]\)/),
  }
}

function isSmsChallenge(body, text) {
  if (body && typeof body === 'object') {
    const view = String(body.view ?? '')
    if (view === 'biometrics' || view === '4') return true
    const list = String(body.authList ?? '')
    if (list.split(',').includes('sms')) return true
  }
  return typeof text === 'string' && text.includes('增强认证')
}

function maskContact(value) {
  if (typeof value !== 'string' || value === '') return ''
  if (/^\d{11}$/.test(value)) return `${value.slice(0, 3)}****${value.slice(-4)}`
  if (/^\d{6,}$/.test(value)) return `${value.slice(0, 3)}****${value.slice(-2)}`
  const at = value.indexOf('@')
  if (at > 1) return `${value.slice(0, 2)}***${value.slice(at)}`
  return value
}

/** Decode a JWT's `exp` (ms) without verifying the signature; the server does that. */
function jwtExpiry(token) {
  if (typeof token !== 'string') return undefined
  const parts = token.split('.')
  if (parts.length !== 3) return undefined
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'))
    return typeof payload?.exp === 'number' && Number.isFinite(payload.exp) ? payload.exp * 1000 : undefined
  } catch {
    return undefined
  }
}

function createCookieJar() {
  const store = new Map()
  return {
    header(origin) {
      const cookies = store.get(origin)
      return cookies ? [...cookies].map(([name, value]) => `${name}=${value}`).join('; ') : ''
    },
    absorb(origin, setCookie) {
      if (!setCookie?.length) return
      const cookies = store.get(origin) ?? new Map()
      for (const cookie of setCookie) {
        const [pair] = cookie.split(';')
        const index = pair.indexOf('=')
        if (index > 0) cookies.set(pair.slice(0, index).trim(), pair.slice(index + 1).trim())
      }
      store.set(origin, cookies)
    },
    clear() {
      store.clear()
    },
  }
}

/**
 * The host may run with NODE_USE_ENV_PROXY=1 and an unusable proxy. Passing an
 * explicit agent keeps IAM/API requests direct.
 */
function directAgent() {
  return new Agent({ keepAlive: false, maxSockets: 8 })
}

export const name = 'tongji-points'
// `credentials` must be a hard dependency: its provider loads the credential
// file during Service.init, so an optional `ctx.get('credentials')` taken at
// apply time can resolve before the file is read and report a saved token as
// "unconfigured". Injecting it makes Cordis wait until the store is ready.
export const inject = ['webServer', 'credentials']

export function apply(ctx, config = {}) {
  const baseUrl = String(config.baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '')
  const apiPrefix = `/${String(config.apiPrefix || DEFAULT_API_PREFIX).replace(/^\/+|\/+$/g, '')}`
  const weeklyPoints = positiveNumber(config.weeklyPoints, DEFAULT_WEEKLY_POINTS)
  const configuredTokensPerPoint = positiveNumber(config.tokensPerPoint, DEFAULT_TOKENS_PER_POINT)
  const tokenRef = String(config.tokenRef || DEFAULT_TOKEN_REF)
  const plainToken = typeof config.token === 'string' && config.token.trim() !== '' ? config.token.trim() : ''
  const routePath = String(config.routePath || '/plugins/tongji-points/api').replace(/\/+$/, '')

  const credentials = ctx.credentials
  const apiOrigin = new URL(baseUrl).origin
  const ssoCallback = new URL(SSO_CALLBACK_PATH, apiOrigin)
  const ssoAvailable = apiOrigin === 'https://agi.tongji.edu.cn'

  /**
   * The platform's discover response points IAM at `/callback`; the SPA route
   * that consumes the token is `/sso/callback`. Depending on deployment the
   * token can appear on either redirect, so accept both.
   */
  function callbackToken(target) {
    if (target.origin !== ssoCallback.origin || target.username || target.password) return undefined
    const path = target.pathname.replace(/\/+$/, '')
    if (path !== '/sso/callback' && path !== '/callback') return undefined
    return target.searchParams.get('token') ?? undefined
  }

  let cache = { at: 0, value: undefined }
  let inflight = undefined
  let tokenCache = { value: undefined, expiresAt: 0 }
  let ssoSession = { jar: undefined, username: undefined }
  let pendingChallenge = undefined
  let loginInflight = undefined
  let loginRequiresAction = false
  let loginBlockedUntil = 0
  let loginFailureMessage = ''
  let credentialWrite = Promise.resolve()
  let authSession = new AbortController()

  function resetAuth({ keepSession = false } = {}) {
    authSession.abort()
    authSession = new AbortController()
    tokenCache = { value: undefined, expiresAt: 0 }
    if (!keepSession) {
      ssoSession.jar?.clear()
      ssoSession = { jar: undefined, username: undefined }
    }
    pendingChallenge?.jar.clear()
    pendingChallenge = undefined
    cache = { at: 0, value: undefined }
    inflight = undefined
    loginInflight = undefined
    loginRequiresAction = false
    loginBlockedUntil = 0
    loginFailureMessage = ''
  }

  function setToken(token) {
    tokenCache = { value: token, expiresAt: jwtExpiry(token) ?? Infinity }
  }

  function tokenIsFresh() {
    if (!tokenCache.value) return false
    if (tokenCache.expiresAt === Infinity) return true
    return Date.now() < tokenCache.expiresAt - 60_000
  }

  function challengeExpired(challenge) {
    return Date.now() >= (challenge.createdAt ?? 0) + SMS_CHALLENGE_TTL
  }

  function describeChallenge(challenge) {
    return {
      kind: 'sms',
      mobile: maskContact(challenge.mobile),
      email: maskContact(challenge.email),
      sentAt: challenge.sentAt ?? 0,
      expiresAt: (challenge.createdAt ?? Date.now()) + SMS_CHALLENGE_TTL,
    }
  }

  async function resolveToken() {
    try {
      const hit = await credentials.resolve(tokenRef)
      if (hit && typeof hit.value === 'string' && hit.value !== '') return hit.value
    } catch {
      // A broken credential store must not hide the plaintext/env fallbacks.
    }
    if (plainToken !== '') return plainToken
    const ambient = process.env[tokenRef]
    if (typeof ambient === 'string' && ambient.trim() !== '') return ambient.trim()
    return undefined
  }

  async function readAccount() {
    if (typeof credentials.readRecord === 'function') {
      const record = await credentials.readRecord(ACCOUNT_KEY)
      if (record?.kind !== 'grant') return undefined
      const payload = record.payload
      const username = typeof payload?.username === 'string' ? payload.username.trim() : ''
      const password = typeof payload?.password === 'string' ? payload.password : ''
      return username !== '' && password !== '' ? { username, password } : undefined
    }
    const hit = await credentials.resolve(ACCOUNT_KEY)
    if (!hit || typeof hit.value !== 'string' || hit.value === '') return undefined
    try {
      const payload = JSON.parse(hit.value)
      const username = typeof payload?.username === 'string' ? payload.username.trim() : ''
      const password = typeof payload?.password === 'string' ? payload.password : ''
      return username !== '' && password !== '' ? { username, password } : undefined
    } catch {
      return undefined
    }
  }

  function writeAccount(account) {
    const write = credentialWrite.then(async () => {
      if (account) {
        if (typeof credentials.modifyRecord === 'function') {
          await credentials.modifyRecord(ACCOUNT_KEY, async () => ({
            kind: 'grant',
            payload: { username: account.username, password: account.password },
          }))
        } else if (typeof credentials.set === 'function') {
          await credentials.set(ACCOUNT_KEY, JSON.stringify(account))
        } else {
          throw new ApiError('unsupported', '当前环境没有可用的凭据存储')
        }
      } else if (typeof credentials.deleteRecord === 'function') {
        await credentials.deleteRecord(ACCOUNT_KEY)
      } else if (typeof credentials.unset === 'function') {
        await credentials.unset(ACCOUNT_KEY)
      }
      resetAuth()
    })
    credentialWrite = write.catch(() => {})
    return write
  }

  async function requestJson(path, token, signal) {
    const url = `${baseUrl}${apiPrefix}${path}`
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout
    const headers = { accept: 'application/json' }
    if (token) headers.authorization = `Bearer ${token}`
    let response
    try {
      response = await fetch(url, { headers, signal: combined })
    } catch (error) {
      if (signal?.aborted) throw new ApiError('aborted', '请求已取消')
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

  async function query(token, signal) {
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
      usage = await requestJson(`/my-coding-plans/${encodeURIComponent(String(planId))}/usage`, token, signal)
    } catch (error) {
      if (error.code === 'unauthorized' || error.code === 'aborted') throw error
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

  // ---------------------------------------------------------------------------
  // Tongji unified identity (IAM) OAuth2 flow
  //
  // Adapted from the MIT-licensed dsh-tongji-agi implementation; see
  // THIRD_PARTY_NOTICES.md. The IAM form/flow details are specific to this
  // deployment and are kept together here so they are easy to re-verify when
  // the IAM login page changes.
  // ---------------------------------------------------------------------------

  function ssoRequest(jar, url, init = {}) {
    init.signal?.throwIfAborted()
    const target = new URL(url)
    const origin = target.origin
    if ((origin !== IAM_ORIGIN && origin !== apiOrigin) || target.username || target.password) {
      throw new ApiError('sso', `发现不受信任的地址：${origin}`)
    }
    if (target.protocol !== 'https:') throw new ApiError('sso', '统一身份认证仅支持 HTTPS')
    const payload = init.body === undefined ? undefined : Buffer.from(init.body, 'utf8')
    const cookie = jar.header(origin)
    const headers = {
      'user-agent': USER_AGENT,
      accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
      'accept-language': 'zh-CN,zh;q=0.9',
      ...(cookie ? { cookie } : {}),
      ...init.headers,
    }
    if (payload) headers['content-length'] = String(payload.length)
    return new Promise((resolve, reject) => {
      const req = httpsRequest(
        {
          protocol: target.protocol,
          host: target.hostname,
          port: target.port || 443,
          path: `${target.pathname}${target.search}`,
          method: init.method ?? 'GET',
          headers,
          agent: directAgent(),
          signal: init.signal,
          timeout: REQUEST_TIMEOUT_MS,
        },
        (res) => {
          const chunks = []
          res.on('data', (chunk) => chunks.push(chunk))
          res.on('error', reject)
          res.on('end', () => {
            jar.absorb(origin, res.headers['set-cookie'])
            resolve({
              url: target.href,
              status: res.statusCode ?? 0,
              headers: res.headers,
              text: Buffer.concat(chunks).toString('utf8'),
            })
          })
        },
      )
      req.on('timeout', () => req.destroy(new Error('同济统一身份认证请求超时')))
      req.on('error', reject)
      if (payload) req.write(payload)
      req.end()
    })
  }

  async function discoverSso(signal) {
    if (!ssoAvailable) {
      throw new ApiError('unsupported', '账号自动登录仅支持 https://agi.tongji.edu.cn')
    }
    const jar = createCookieJar()
    const response = await ssoRequest(
      jar,
      `${apiOrigin}${apiPrefix}/auth/sso/discover?domain=${encodeURIComponent(SSO_DOMAIN)}`,
      { signal },
    )
    let payload
    try {
      payload = response.text === '' ? null : JSON.parse(response.text)
    } catch {
      payload = null
    }
    const redirectUrl = payload?.data?.redirect_url
    if (response.status !== 200 || payload?.code !== 200 || typeof redirectUrl !== 'string' || redirectUrl === '') {
      throw new ApiError('sso', payload?.message || `统一身份认证发现失败（HTTP ${response.status}）`)
    }
    return redirectUrl
  }

  async function followToToken(jar, first, signal) {
    let current = first
    for (let hop = 0; current.headers.location && hop < MAX_SSO_HOPS; hop += 1) {
      const target = new URL(current.headers.location, current.url)
      const token = callbackToken(target)
      if (token) return token
      current = await ssoRequest(jar, target, { signal })
    }
    throw new ApiError('sso', `统一身份认证未返回访问令牌（HTTP ${current.status}）`)
  }

  /** Reuse the IAM session cookie to get a fresh JWT without a password. */
  async function silentLogin(jar, signal) {
    const authorize = await discoverSso(signal)
    let current = await ssoRequest(jar, authorize, { signal })
    for (let hop = 0; hop < MAX_SSO_HOPS; hop += 1) {
      if (current.status >= 300 && current.status < 400 && current.headers.location) {
        const target = new URL(current.headers.location, current.url)
        const token = callbackToken(target)
        if (token) return token
        current = await ssoRequest(jar, target, { signal })
        continue
      }
      // A 200 means IAM wants the login form again; the session is gone.
      return undefined
    }
    return undefined
  }

  async function sendSmsCode(challenge, signal) {
    const body = new URLSearchParams({
      j_username: challenge.username,
      authenFlag: '',
      type: 'sms',
    }).toString()
    let response
    try {
      response = await ssoRequest(challenge.jar, `${IAM_ORIGIN}/idp/sendCheckCode.do`, {
        method: 'POST',
        signal,
        headers: {
          'content-type': 'application/x-www-form-urlencoded; charset=UTF-8',
          'x-requested-with': 'XMLHttpRequest',
          accept: '*/*',
          origin: IAM_ORIGIN,
          referer: `${IAM_ORIGIN}/idp/authcenter/ActionAuthChain?entityId=${challenge.entityId || IAM_ENTITY_ID}&authnLcKey=${challenge.authnLcKey}`,
        },
        body,
      })
    } catch (error) {
      if (signal?.aborted || error?.name === 'AbortError' || error?.code === 'ABORT_ERR') {
        throw new ApiError('aborted', '请求已取消')
      }
      return error?.message ?? String(error)
    }
    if (response.status !== 200) return `HTTP ${response.status}`
    if (/TooFast|过于频繁/i.test(response.text)) return '验证码发送过于频繁，请稍后再试'
    if (!/Successmsg|success/i.test(response.text)) return response.text.slice(0, 200) || '未知错误'
    challenge.sentAt = Date.now()
    return undefined
  }

  /**
   * Walk the IAM OAuth2 flow. Returns `{ kind: 'token', token, jar }` or
   * `{ kind: 'challenge', challenge }` when IAM asks for an SMS code.
   *
   * Key details (all are required by this IAM deployment):
   *   1. the state comes from sso/discover; do not invent it;
   *   2. credentials go through two POSTs: ActionAuthChain (ajax) then AuthnEngine;
   *   3. j_checkcode must echo the prompt text when no captcha is shown;
   *   4. the JWT appears on the /sso/callback?token=... redirect, not as a code.
   */
  async function ssoStart(account, signal) {
    const authorize = await discoverSso(signal)
    const jar = createCookieJar()
    try {
      let page = await ssoRequest(jar, authorize, { signal })
      for (let hop = 0; hop < 3 && page.status >= 300 && page.status < 400; hop += 1) {
        const location = page.headers.location
        if (!location) break
        page = await ssoRequest(jar, new URL(location, page.url), { signal })
      }
      if (page.status !== 200) throw new ApiError('sso', `打开统一身份认证登录页失败（HTTP ${page.status}）`)

      const form = readLoginForm(page.text)
      if (!form.action || !form.authnLcKey) throw new ApiError('sso', '未找到统一身份认证登录表单')
      const action = new URL(form.action, page.url)
      if (new URL(page.url).origin !== IAM_ORIGIN || action.origin !== IAM_ORIGIN || action.username || action.password) {
        throw new ApiError('sso', '登录表单不属于同济统一身份认证')
      }
      const entityId = action.searchParams.get('entityId') || IAM_ENTITY_ID

      const payload = new URLSearchParams({
        j_username: account.username,
        j_password: account.password,
        j_checkcode: IAM_LOGIN_FIELD_CHECKCODE,
        op: 'login',
        spAuthChainCode: form.chainCode ?? '',
        authnLcKey: form.authnLcKey,
      }).toString()
      const referer = `${IAM_ORIGIN}/idp/authcenter/ActionAuthChain?entityId=${entityId}&authnLcKey=${form.authnLcKey}`
      const commonHeaders = {
        'content-type': 'application/x-www-form-urlencoded',
        origin: IAM_ORIGIN,
        referer,
      }

      const ajax = await ssoRequest(jar, `${IAM_ORIGIN}/idp/authcenter/ActionAuthChain?authnLcKey=${encodeURIComponent(form.authnLcKey)}`, {
        method: 'POST',
        signal,
        headers: {
          ...commonHeaders,
          'content-type': 'application/x-www-form-urlencoded; charset=UTF-8',
          'x-requested-with': 'XMLHttpRequest',
          accept: '*/*',
        },
        body: payload,
      })
      const ajaxText = ajax.text
      let ajaxBody
      try {
        ajaxBody = JSON.parse(ajaxText)
      } catch {
        ajaxBody = undefined
      }
      if (ajaxBody?.loginFailed !== 'false' && ajaxBody?.loginFailed !== false) {
        if (isSmsChallenge(ajaxBody, ajaxText)) {
          const challenge = {
            jar,
            username: account.username,
            entityId,
            authnLcKey: form.authnLcKey,
            chainCode: ajaxBody?.spAuthChainCode ?? form.chainCode ?? '',
            mobile: typeof ajaxBody?.mobile === 'string' ? ajaxBody.mobile : '',
            email: typeof ajaxBody?.email === 'string' ? ajaxBody.email : '',
            sentAt: 0,
            createdAt: Date.now(),
          }
          const failure = await sendSmsCode(challenge, signal)
          if (failure) throw new ApiError('sso', `发送短信验证码失败：${failure}`)
          return { kind: 'challenge', challenge }
        }
        throw new ApiError(
          'login-failed',
          ajaxBody?.loginFailed === 'true' ? '账号或密码不正确' : ajaxText.slice(0, 200) || `统一身份认证失败（HTTP ${ajax.status}）`,
        )
      }

      const submit = await ssoRequest(jar, action, { method: 'POST', headers: commonHeaders, body: payload, signal })
      return { kind: 'token', token: await followToToken(jar, submit, signal), jar }
    } catch (error) {
      jar.clear()
      throw error
    }
  }

  /** Finish IAM's SMS enhanced authentication and return a fresh JWT. */
  async function ssoFinish(challenge, code, signal) {
    const { jar, authnLcKey } = challenge
    const payload = new URLSearchParams({
      j_username: challenge.username,
      type: 'sms',
      sms_checkcode: code,
      popViewException: 'Pop2',
      op: 'login',
      spAuthChainCode: challenge.chainCode ?? '',
      j_checkcode: IAM_LOGIN_FIELD_CHECKCODE,
    }).toString()
    const chainUrl = `${IAM_ORIGIN}/idp/authcenter/ActionAuthChain?authnLcKey=${encodeURIComponent(authnLcKey)}&doBiomAuth=1`
    const entityId = challenge.entityId || IAM_ENTITY_ID
    const headers = {
      'content-type': 'application/x-www-form-urlencoded',
      origin: IAM_ORIGIN,
      referer: `${IAM_ORIGIN}/idp/authcenter/ActionAuthChain?entityId=${entityId}&authnLcKey=${authnLcKey}`,
    }

    const check = await ssoRequest(jar, chainUrl, {
      method: 'POST',
      signal,
      headers: {
        ...headers,
        'content-type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'x-requested-with': 'XMLHttpRequest',
        accept: '*/*',
      },
      body: payload,
    })
    let answer
    try {
      answer = JSON.parse(check.text)
    } catch {
      throw new ApiError('sms-invalid', `验证码校验响应无法解析（HTTP ${check.status}）`)
    }
    const passed = answer && (answer.loginFailed === 'false' || answer.loginFailed === false || answer.loginFailed === undefined)
    if (check.status !== 200 || !passed) {
      const tip = answer?.authnErrorTip || answer?.loginFailed || ''
      if (/验证码|错误|过期|不正确/.test(tip)) {
        throw new ApiError('sms-invalid', `短信验证码不正确或已过期：${tip}`)
      }
      throw new ApiError('sms-invalid', tip || `验证码校验失败（HTTP ${check.status}）`)
    }
    const submit = await ssoRequest(
      jar,
      `${IAM_ORIGIN}/idp/AuthnEngine?currentAuth=${encodeURIComponent(SMS_CURRENT_AUTH)}&authnLcKey=${encodeURIComponent(authnLcKey)}&entityId=${entityId}`,
      { method: 'POST', headers, body: payload, signal },
    )
    return followToToken(jar, submit, signal)
  }

  async function login(account, signal) {
    if (pendingChallenge) {
      if (challengeExpired(pendingChallenge)) {
        pendingChallenge.jar.clear()
        pendingChallenge = undefined
        loginRequiresAction = true
        loginFailureMessage = '短信验证已过期，请重新登录'
        throw new ApiError('sms-expired', loginFailureMessage)
      }
      throw new SmsChallengePending(pendingChallenge)
    }
    if (loginRequiresAction) {
      throw new ApiError('sms-expired', loginFailureMessage || '短信验证已过期，请重新登录')
    }
    if (Date.now() < loginBlockedUntil) {
      throw new ApiError('login-failed', loginFailureMessage || '登录失败，请稍后重试')
    }
    if (loginInflight) return loginInflight
    const session = authSession
    const run = (async () => {
      if (ssoSession.jar && ssoSession.username === account.username) {
        try {
          const token = await silentLogin(ssoSession.jar, signal)
          if (token) {
            if (signal.aborted || session !== authSession) throw new ApiError('aborted', '请求已取消')
            setToken(token)
            return token
          }
        } catch (error) {
          if (signal.aborted || error?.name === 'AbortError' || error?.code === 'ABORT_ERR' || error?.code === 'aborted') {
            throw new ApiError('aborted', '请求已取消')
          }
          // The IAM session may have expired; fall through to a full login.
        }
      }
      const outcome = await ssoStart(account, signal)
      if (signal.aborted || session !== authSession) {
        if (outcome.kind === 'challenge') outcome.challenge.jar.clear()
        else outcome.jar?.clear()
        throw new ApiError('aborted', '请求已取消')
      }
      if (outcome.kind === 'challenge') {
        pendingChallenge = outcome.challenge
        throw new SmsChallengePending(outcome.challenge)
      }
      ssoSession = { jar: outcome.jar, username: account.username }
      setToken(outcome.token)
      loginBlockedUntil = 0
      loginFailureMessage = ''
      return outcome.token
    })()
    const tracked = run.catch((error) => {
      if (error instanceof SmsChallengePending) throw error
      if (signal.aborted || error?.name === 'AbortError' || error?.code === 'ABORT_ERR' || error?.code === 'aborted') {
        throw new ApiError('aborted', '请求已取消')
      }
      if (error?.code === 'unsupported' || error?.code === 'sms-expired') throw error
      loginBlockedUntil = Date.now() + LOGIN_COOLDOWN_MS
      loginFailureMessage = error?.message ? String(error.message) : String(error)
      throw new ApiError('login-failed', loginFailureMessage)
    }).finally(() => {
      if (loginInflight === tracked) loginInflight = undefined
    })
    loginInflight = tracked
    return tracked
  }

  async function ensureAccountToken(account, signal) {
    if (tokenIsFresh()) return tokenCache.value
    return login(account, signal)
  }

  function unconfiguredState() {
    return {
      ok: false,
      code: 'unconfigured',
      configured: false,
      authMode: 'none',
      message: '尚未配置同济平台登录令牌或统一身份认证账号',
      weeklyPoints,
      resetAt: nextWeeklyReset(),
    }
  }

  function errorState(error, { account, configured, authMode } = {}) {
    const base = {
      ok: false,
      configured: configured ?? Boolean(account),
      authMode: authMode ?? (account ? 'account' : 'token'),
      username: account?.username,
      weeklyPoints,
      resetAt: nextWeeklyReset(),
    }
    if (error instanceof SmsChallengePending) {
      return {
        ...base,
        code: 'sms-required',
        challenge: describeChallenge(error.challenge),
        message: '需要短信验证码',
      }
    }
    const code = error instanceof ApiError ? error.code : 'internal'
    return {
      ...base,
      code,
      message: error?.message ? String(error.message) : String(error),
      status: error instanceof ApiError ? error.status : 0,
      retryAt: code === 'login-failed' || code === 'sms-expired'
        ? (loginBlockedUntil > Date.now() ? new Date(loginBlockedUntil).toISOString() : undefined)
        : undefined,
    }
  }

  async function loadState(force) {
    if (!force && cache.value !== undefined && Date.now() - cache.at < CACHE_TTL_MS) return cache.value
    if (inflight) return inflight
    const signal = authSession.signal
    const run = (async () => {
      let account
      try {
        account = await readAccount()
      } catch {
        account = undefined
      }

      if (account) {
        try {
          let token = await ensureAccountToken(account, signal)
          let value
          try {
            value = await query(token, signal)
          } catch (error) {
            if (error.code !== 'unauthorized') throw error
            tokenCache = { value: undefined, expiresAt: 0 }
            token = await login(account, signal)
            value = await query(token, signal)
          }
          const withAuth = {
            ...value,
            authMode: 'account',
            username: account.username,
            tokenExpiresAt: tokenCache.expiresAt === Infinity ? undefined : new Date(tokenCache.expiresAt).toISOString(),
          }
          if (signal.aborted) return cache.value ?? unconfiguredState()
          cache = { at: Date.now(), value: withAuth }
          return withAuth
        } catch (error) {
          if (signal.aborted) return cache.value ?? unconfiguredState()
          const value = errorState(error, { account })
          cache = { at: Date.now(), value }
          return value
        }
      }

      const token = await resolveToken()
      if (!token) {
        const value = unconfiguredState()
        cache = { at: Date.now(), value }
        return value
      }
      try {
        const value = { ...(await query(token, signal)), authMode: 'token' }
        if (signal.aborted) return cache.value ?? unconfiguredState()
        cache = { at: Date.now(), value }
        return value
      } catch (error) {
        if (signal.aborted) return cache.value ?? unconfiguredState()
        const value = errorState(error, { configured: true, authMode: 'token' })
        cache = { at: Date.now(), value }
        return value
      }
    })()
    const cleanup = () => {
      if (inflight === run) inflight = undefined
    }
    run.then(cleanup, cleanup)
    inflight = run
    return run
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
      if (suffix === '/login' && method === 'POST') {
        const account = await readAccount()
        if (!account) {
          sendJson(res, 200, unconfiguredState())
          return
        }
        resetAuth({ keepSession: true })
        sendJson(res, 200, await loadState(true))
        return
      }
      if (suffix === '/account' && method === 'POST') {
        const body = await readJsonBody(req)
        const username = typeof body.username === 'string' ? body.username.trim() : ''
        const password = typeof body.password === 'string' ? body.password : ''
        if (username.length < 1 || username.length > 128 || /[\u0000-\u001f\u007f]/.test(username)) {
          sendJson(res, 200, { ok: false, code: 'invalid', message: '账号格式不正确' })
          return
        }
        if (password.length < 1 || password.length > 256) {
          sendJson(res, 200, { ok: false, code: 'invalid', message: '密码格式不正确' })
          return
        }
        if (!credentials) {
          sendJson(res, 200, { ok: false, code: 'unsupported', message: '当前环境没有可用的凭据存储' })
          return
        }
        await writeAccount({ username, password })
        if (typeof credentials.unset === 'function') {
          try {
            await credentials.unset(tokenRef)
          } catch {
            // A manual token is ignored while an account is configured.
          }
        }
        const state = await loadState(true)
        sendJson(res, 200, { ...state, saved: true })
        return
      }
      if (suffix === '/account' && method === 'DELETE') {
        await writeAccount(undefined)
        sendJson(res, 200, { ...(await loadState(true)), removed: true })
        return
      }
      if (suffix === '/code' && method === 'POST') {
        const body = await readJsonBody(req)
        const code = typeof body.code === 'string' ? body.code.trim() : ''
        if (!/^\d{1,6}$/.test(code)) {
          sendJson(res, 200, { ok: false, code: 'invalid', message: '请输入短信中的数字验证码' })
          return
        }
        const challenge = pendingChallenge
        if (!challenge) {
          sendJson(res, 200, { ...(cache.value ?? unconfiguredState()), ok: false, code: 'no-challenge', message: '没有待验证的登录请求，请重新登录' })
          return
        }
        if (challenge.busy) {
          sendJson(res, 200, { ...(cache.value ?? unconfiguredState()), ok: false, code: 'busy', message: '正在处理短信验证码，请稍候' })
          return
        }
        if (challengeExpired(challenge)) {
          challenge.jar.clear()
          pendingChallenge = undefined
          loginRequiresAction = true
          loginFailureMessage = '短信验证已过期，请重新登录'
          const state = errorState(new ApiError('sms-expired', loginFailureMessage), { account: { username: challenge.username } })
          cache = { at: Date.now(), value: state }
          sendJson(res, 200, state)
          return
        }
        challenge.busy = true
        try {
          const token = await ssoFinish(challenge, code, authSession.signal)
          pendingChallenge = undefined
          ssoSession = { jar: challenge.jar, username: challenge.username }
          setToken(token)
          cache = { at: 0, value: undefined }
          const state = await loadState(true)
          sendJson(res, 200, { ...state, codeSubmitted: true })
        } catch (error) {
          const state = {
            ...(cache.value ?? unconfiguredState()),
            ok: false,
            code: error instanceof ApiError ? error.code : (error?.name === 'AbortError' ? 'aborted' : 'sms-invalid'),
            configured: true,
            authMode: 'account',
            username: challenge.username,
            challenge: describeChallenge(challenge),
            message: error?.message ? String(error.message) : String(error),
          }
          cache = { at: Date.now(), value: state }
          sendJson(res, 200, state)
        } finally {
          challenge.busy = false
        }
        return
      }
      if (suffix === '/code/resend' && method === 'POST') {
        const challenge = pendingChallenge
        if (!challenge) {
          sendJson(res, 200, { ...(cache.value ?? unconfiguredState()), ok: false, code: 'no-challenge', message: '没有待验证的登录请求，请重新登录' })
          return
        }
        if (challenge.busy) {
          sendJson(res, 200, { ...(cache.value ?? unconfiguredState()), ok: false, code: 'busy', message: '正在处理短信验证码，请稍候' })
          return
        }
        if (challengeExpired(challenge)) {
          challenge.jar.clear()
          pendingChallenge = undefined
          loginRequiresAction = true
          loginFailureMessage = '短信验证已过期，请重新登录'
          const state = errorState(new ApiError('sms-expired', loginFailureMessage), { account: { username: challenge.username } })
          cache = { at: Date.now(), value: state }
          sendJson(res, 200, state)
          return
        }
        challenge.busy = true
        try {
          const failure = await sendSmsCode(challenge, authSession.signal)
          if (failure) throw new ApiError('sms-resend', failure)
          const state = {
            ...(cache.value ?? unconfiguredState()),
            ok: false,
            code: 'sms-required',
            configured: true,
            authMode: 'account',
            username: challenge.username,
            challenge: describeChallenge(challenge),
            message: '验证码已重新发送',
            weeklyPoints,
            resetAt: nextWeeklyReset(),
          }
          cache = { at: Date.now(), value: state }
          sendJson(res, 200, state)
        } catch (error) {
          const state = {
            ...(cache.value ?? unconfiguredState()),
            ok: false,
            code: error instanceof ApiError ? error.code : 'sms-resend',
            configured: true,
            authMode: 'account',
            username: challenge.username,
            challenge: describeChallenge(challenge),
            message: error?.message ? String(error.message) : String(error),
            weeklyPoints,
            resetAt: nextWeeklyReset(),
          }
          cache = { at: Date.now(), value: state }
          sendJson(res, 200, state)
        } finally {
          challenge.busy = false
        }
        return
      }
      if (suffix === '/token' && method === 'POST') {
        const body = await readJsonBody(req)
        const token = typeof body.token === 'string' ? body.token.trim() : ''
        if (token.length < 16 || token.length > 8192 || /\s/.test(token)) {
          sendJson(res, 200, { ok: false, code: 'invalid', message: '令牌格式不正确' })
          return
        }
        if (!credentials || typeof credentials.set !== 'function') {
          sendJson(res, 200, { ok: false, code: 'unsupported', message: '当前环境没有可用的凭据存储' })
          return
        }
        await writeAccount(undefined)
        await credentials.set(tokenRef, token)
        cache = { at: 0, value: undefined }
        const state = await loadState(true)
        sendJson(res, 200, { ...state, saved: true })
        return
      }
      if (suffix === '/token' && method === 'DELETE') {
        if (credentials && typeof credentials.unset === 'function') await credentials.unset(tokenRef)
        resetAuth()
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

  ctx.effect(() => () => {
    authSession.abort()
    ssoSession.jar?.clear()
    pendingChallenge?.jar.clear()
    pendingChallenge = undefined
  }, 'tongji-points: cleanup')

  ctx.effect(
    () => ctx.webServer.register({ kind: 'prefix', path: routePath, handler: handle }),
    'tongji-points: api route',
  )
}
