/**
 * Magpie provider plugin for the Tongji AI platform (agi.tongji.edu.cn).
 *
 * The platform bills a weekly points allowance per plan. Magpie asks a plugin
 * for two things this plugin answers:
 *
 *   auth.usage  -> the weekly points window on the account's card, in
 *                  `magpie quota` and at `GET /v1/magpie/quotas`
 *   loader      -> the OpenAI-compatible endpoint at {baseUrl}/v1, signed with
 *                  the account's `sk-...` inference key
 *
 * Signing in is the Tongji unified identity (IAM) flow: the console API is
 * protected by the browser-session JWT, which is short-lived and is renewed
 * from the stored account. Accounts that IAM sends through SMS enhanced
 * authentication cannot finish a silent sign-in here; the plugin says so and
 * offers the pasted-token method instead.
 *
 * Everything network-facing takes `fetchImpl` from the plugin options so the
 * tests can answer requests without a network. It is never set by JSON options.
 */

import { createIamClient, jwtExpiry, maskContact } from './lib/iam.mjs'
import { createPointsClient, nextWeeklyReset } from './lib/tongji.mjs'
import { DEFAULT_USD_PER_POINT, pointsForModel, usdCost } from './pricing.mjs'

const PROVIDER = 'tongji'
const DEFAULT_BASE_URL = 'https://agi.tongji.edu.cn'
const OFFICIAL_ORIGIN = 'https://agi.tongji.edu.cn'
const DEFAULT_API_PREFIX = '/api/v1'
const DEFAULT_WEEKLY_POINTS = 1000
const DEFAULT_TOKENS_PER_POINT = 100000
const CACHE_TTL_MS = 60_000
const WEEK_SECONDS = 7 * 24 * 60 * 60
const TOKEN_LEAD_MS = 30_000

/**
 * Models the platform serves. The live list (`GET /v1/models`) replaces this
 * one whenever it can be read; this is what a fresh account starts with.
 */
const MODELS = {
  'DeepSeek-V4.1-Flash': { name: 'DeepSeek-V4.1-Flash', tool_call: true },
  'Kimi-K3.1-Pro': { name: 'Kimi-K3.1-Pro', tool_call: true },
  'GLM-5.3': { name: 'GLM-5.3', tool_call: true },
  'GLM-5.3-Flash': { name: 'GLM-5.3-Flash', tool_call: true },
  'MiniMax-M3.1-Flash': { name: 'MiniMax-M3.1-Flash', tool_call: true },
  'MiMo-V2.6-Pro': { name: 'MiMo-V2.6-Pro', tool_call: true },
  'MiMo-V2.6-Flash': { name: 'MiMo-V2.6-Flash', tool_call: true },
  'Qwen3.8-Flash-Next': { name: 'Qwen3.8-Flash-Next', tool_call: true },
  'Qwen3.8-27B': { name: 'Qwen3.8-27B', tool_call: true },
}

/**
 * The inference key is the credential that does the work; the unified-identity
 * sign-in only reads the points wallet. Every sign-in method asks for it.
 */
const API_KEY_PROMPT = {
  type: 'password',
  key: 'apiKey',
  message: '推理密钥 sk-…（模型请求用它；统一身份认证只用来查积分）',
  placeholder: 'sk-…',
  validate: value => {
    const key = String(value ?? '').trim()
    if (key === '') return '请填入 sk- 推理密钥；模型请求不能只用登录令牌'
    if (!key.startsWith('sk-')) return '同济推理密钥以 sk- 开头'
    return undefined
  },
}

function positiveNumber(value, fallback) {
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) && n > 0 ? n : fallback
}

function trimSlash(value) {
  return String(value).replace(/\/+$/, '')
}

function normalizePrefix(value) {
  return `/${String(value).replace(/^\/+|\/+$/g, '')}`
}

function messageOf(error) {
  return error?.message ? String(error.message) : String(error)
}

function tokenOf(auth) {
  if (!auth || typeof auth !== 'object') return ''
  return typeof auth.access === 'string' ? auth.access : (typeof auth.key === 'string' ? auth.key : '')
}

function apiKeyOf(auth) {
  if (!auth || typeof auth !== 'object') return ''
  if (typeof auth.apiKey === 'string' && auth.apiKey !== '') return auth.apiKey
  if (auth.metadata && typeof auth.metadata.apiKey === 'string') return auth.metadata.apiKey
  return ''
}

function usernameOf(auth) {
  if (!auth || typeof auth !== 'object') return undefined
  if (typeof auth.username === 'string' && auth.username !== '') return auth.username
  if (typeof auth.accountId === 'string' && auth.accountId !== '') return auth.accountId
  if (auth.metadata && typeof auth.metadata.username === 'string') return auth.metadata.username
  return undefined
}

/** The IAM credentials kept in the account's `refresh` field, if any. */
function credentialsOf(auth) {
  if (typeof auth?.refresh !== 'string' || auth.refresh === '') return undefined
  try {
    const parsed = JSON.parse(auth.refresh)
    const username = typeof parsed?.username === 'string' ? parsed.username.trim() : ''
    const password = typeof parsed?.password === 'string' ? parsed.password : ''
    return username !== '' && password !== '' ? { username, password } : undefined
  } catch {
    return undefined
  }
}

function formatPoints(value) {
  if (!Number.isFinite(value)) return '—'
  return Number.isInteger(value) ? String(value) : value.toFixed(1)
}

/** Map a points reading onto magpie's `auth.usage` result. */
function usageOf(state, auth) {
  const percent = state.included > 0 ? Math.round((state.used / state.included) * 1000) / 10 : undefined
  return {
    plan: state.planName,
    user: usernameOf(auth),
    until: state.planExpiresAt,
    windows: [
      {
        name: '本周积分',
        ...(percent === undefined ? {} : { used: percent }),
        amount: state.used,
        limit: state.included,
        unit: '积分',
        resetsAt: state.resetAt,
        span: WEEK_SECONDS,
        display: `${formatPoints(state.used)} / ${formatPoints(state.included)} 积分`,
      },
    ],
  }
}

export const TongjiAuthPlugin = async (input = {}, options = {}) => {
  const config = { ...(input?.magpie?.options ?? {}), ...(options ?? {}) }
  const baseUrl = trimSlash(config.baseUrl || DEFAULT_BASE_URL)
  const apiPrefix = normalizePrefix(config.apiPrefix || DEFAULT_API_PREFIX)
  const weeklyPoints = positiveNumber(config.weeklyPoints, DEFAULT_WEEKLY_POINTS)
  const tokensPerPoint = positiveNumber(config.tokensPerPoint, DEFAULT_TOKENS_PER_POINT)
  const usdPerPoint = positiveNumber(config.usdPerPoint, DEFAULT_USD_PER_POINT)
  const pricingOverrides = config.pricing && typeof config.pricing === 'object' ? config.pricing : undefined
  const basePointsPerMillion = 1_000_000 / tokensPerPoint
  const fetchImpl = typeof config.fetchImpl === 'function' ? config.fetchImpl : undefined

  const apiOrigin = new URL(baseUrl).origin
  const ssoAvailable = apiOrigin === OFFICIAL_ORIGIN
  const iam = createIamClient({ apiOrigin, apiPrefix, fetchImpl })
  const points = createPointsClient({ baseUrl, apiPrefix, fetchImpl })

  /** IAM cookie jars kept in memory, so a renewal can skip the password. */
  const sessions = new Map()
  /** Points readings by token, so magpie's periodic reads stay cheap. */
  const cache = new Map()

  function cachedReading(token) {
    const hit = cache.get(token)
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.value
    return undefined
  }

  async function readState(auth, signal) {
    const token = tokenOf(auth)
    if (!token) {
      throw Object.assign(new Error('尚未登录同济 AI 平台'), { code: 'unauthorized' })
    }
    const expires = jwtExpiry(token)
    if (expires !== undefined && Date.now() > expires - TOKEN_LEAD_MS) {
      throw Object.assign(new Error('登录令牌已过期，请重新登录'), { code: 'unauthorized', signIn: 'expired' })
    }
    const cached = cachedReading(token)
    if (cached) return cached

    const value = await points.readPoints(token, { weeklyPoints, tokensPerPoint, signal })
    cache.set(token, { at: Date.now(), value })
    if (cache.size > 8) {
      const oldest = cache.keys().next().value
      cache.delete(oldest)
    }
    return value
  }

  function signedIn(token, account) {
    return {
      type: 'success',
      access: token,
      refresh: JSON.stringify({ username: account.username, password: account.password }),
      expires: jwtExpiry(token) ?? Date.now() + 3_600_000,
      accountId: account.username,
      username: account.username,
      ...(account.apiKey ? { apiKey: account.apiKey } : {}),
    }
  }

  /**
   * Password sign-in. Magpie only finishes a sign-in through the `callback`
   * an `authorize` returns, so this always answers with one: the credentials
   * are already checked here, and the callback hands back the result (or, for
   * an account IAM sends through SMS, asks for the code first).
   */
  async function startSignIn(account) {
    const outcome = await iam.ssoStart(account)
    if (outcome.kind === 'token') {
      sessions.set(account.username, outcome.jar)
      const success = signedIn(outcome.token, account)
      return {
        // The credentials came from magpie's prompts, so there is no page to open.
        method: 'auto',
        async callback() {
          return success
        },
      }
    }

    const contact = maskContact(outcome.challenge.mobile) || maskContact(outcome.challenge.email)
    const failure = await iam.sendSmsCode(outcome.challenge)
    if (failure) {
      return { type: 'failed', error: `发送短信验证码失败：${failure}` }
    }
    return {
      instructions: `该账号需要短信增强认证。验证码已发送到 ${contact || '绑定的手机'}，请把收到的验证码填到下面的输入框。`,
      method: 'code',
      async callback(code) {
        try {
          const token = await iam.ssoFinish(outcome.challenge, String(code ?? '').trim())
          sessions.set(account.username, outcome.challenge.jar)
          return signedIn(token, account)
        } catch (error) {
          return { type: 'failed', error: messageOf(error) }
        }
      },
    }
  }

  /**
   * One model as magpie reads it: its name, and what it costs in US$ per
   * million tokens, converted from the points table. `cheap` and
   * `free-cheap` routing sort by that price.
   */
  function pricedModel(id, known) {
    const base = known ?? MODELS[id] ?? { name: id, tool_call: true }
    const points = pointsForModel(id, { basePointsPerMillion, overrides: pricingOverrides })
    return { ...base, id, name: base.name ?? id, cost: usdCost(points, usdPerPoint) }
  }

  const hooks = {
    config: async (cfg) => {
      cfg.provider ??= {}
      cfg.provider[PROVIDER] ??= {
        name: '同济 AI 平台',
        npm: '@ai-sdk/openai-compatible',
        api: `${baseUrl}/v1`,
        models: Object.fromEntries(Object.keys(MODELS).map(id => [id, pricedModel(id)])),
      }
    },

    auth: {
      provider: PROVIDER,
      methods: [
        {
          type: 'oauth',
          label: '统一身份认证（学号/工号 + 密码）',
          prompts: [
            {
              type: 'text',
              key: 'username',
              message: '学号 / 工号',
              placeholder: '如 2051234',
              validate: value => (String(value ?? '').trim() === '' ? '请填入学号或工号' : undefined),
            },
            {
              type: 'password',
              key: 'password',
              message: '统一身份认证密码',
              validate: value => (String(value ?? '') === '' ? '请填入密码' : undefined),
            },
            API_KEY_PROMPT,
          ],
          async authorize(inputs) {
            if (!ssoAvailable) {
              return { type: 'failed', error: '统一身份认证只对 https://agi.tongji.edu.cn 开放' }
            }
            const username = String(inputs?.username ?? '').trim()
            const password = String(inputs?.password ?? '')
            const apiKey = String(inputs?.apiKey ?? '').trim()
            if (username === '' || password === '') {
              return { type: 'failed', error: '学号/工号与密码都不能为空' }
            }
            if (apiKey === '') {
              return { type: 'failed', error: '请填入 sk- 推理密钥：模型请求用它，统一身份认证只用来查积分' }
            }
            try {
              return await startSignIn({ username, password, apiKey })
            } catch (error) {
              return { type: 'failed', error: messageOf(error) }
            }
          },
        },
        {
          type: 'oauth',
          label: '粘贴控制台令牌',
          prompts: [API_KEY_PROMPT],
          async authorize(inputs) {
            const apiKey = String(inputs?.apiKey ?? '').trim()
            if (apiKey === '') {
              return { type: 'failed', error: '请填入 sk- 推理密钥：模型请求用它，控制台令牌只用来查积分' }
            }
            return {
              url: baseUrl,
              instructions:
                '在浏览器登录同济 AI 平台，打开开发者工具 Console，执行 copy(sessionStorage.getItem("access_token"))，把复制到的令牌粘贴到下面的输入框。',
              method: 'code',
              async callback(code) {
                const token = String(code ?? '').trim()
                if (token.split('.').length !== 3) {
                  return { type: 'failed', error: '这看起来不是 JWT，请粘贴完整的 access_token' }
                }
                try {
                  await points.readPoints(token, { weeklyPoints, tokensPerPoint })
                } catch (error) {
                  return { type: 'failed', error: messageOf(error) }
                }
                return {
                  type: 'success',
                  access: token,
                  expires: jwtExpiry(token) ?? Date.now() + 3_600_000,
                  ...(apiKey ? { apiKey } : {}),
                }
              },
            }
          },
        },
      ],

      /**
       * Renew the console JWT before it runs out. The IAM session cookie is
       * tried first; a full password login is the fallback. An SMS challenge
       * cannot be answered from here, so the account is marked as needing a
       * new sign-in instead.
       */
      async refresh(auth) {
        const credentials = credentialsOf(auth)
        if (!credentials) return undefined

        const jar = sessions.get(credentials.username)
        if (jar) {
          try {
            const token = await iam.silentLogin(jar)
            if (token) return { access: token, expires: jwtExpiry(token) ?? Date.now() + 3_600_000 }
          } catch {
            // The IAM session may be gone; fall through to a full login.
          }
        }

        let outcome
        try {
          outcome = await iam.ssoStart(credentials)
        } catch (error) {
          // A refused sign-in must not be retried every 30 seconds: mark the
          // account so the user signs in again. Network trouble is retried.
          if (error?.code === 'network' || error?.code === 'aborted') throw error
          throw Object.assign(new Error(messageOf(error)), { signIn: 'expired' })
        }
        if (outcome.kind === 'challenge') {
          sessions.delete(credentials.username)
          throw Object.assign(new Error('该账号需要短信验证码，请重新登录（可改用「粘贴控制台令牌」）'), { signIn: 'expired' })
        }
        sessions.set(credentials.username, outcome.jar)
        return { access: outcome.token, expires: jwtExpiry(outcome.token) ?? Date.now() + 3_600_000 }
      },

      async loader(getAuth) {
        const auth = await getAuth()
        const key = apiKeyOf(auth)
        if (!key) return {}
        return { baseURL: `${baseUrl}/v1`, apiKey: key }
      },

      /** The weekly points window, as magpie's account card reads it. */
      async usage(getAuth) {
        let auth
        try {
          auth = await getAuth()
        } catch {
          auth = undefined
        }
        try {
          const state = await readState(auth)
          return usageOf(state, auth)
        } catch (error) {
          const expired = error?.signIn === 'expired' || error?.code === 'unauthorized'
          return {
            error: messageOf(error),
            windows: [],
            ...(expired ? { signIn: 'expired' } : {}),
          }
        }
      },
    },

    provider: {
      id: PROVIDER,
      async models(provider, { auth } = {}) {
        const known = provider?.models
        const key = apiKeyOf(auth)
        if (!key) return known ?? {}
        try {
          const response = await (fetchImpl ?? fetch)(`${baseUrl}/v1/models`, {
            headers: { authorization: `Bearer ${key}` },
            signal: AbortSignal.timeout(8_000),
          })
          if (!response.ok) {
            return fallback(known, `平台返回 HTTP ${response.status}`)
          }
          const payload = await response.json()
          const list = Array.isArray(payload?.data) ? payload.data : []
          const ids = list
            .map(model => (typeof model?.id === 'string' ? model.id : ''))
            .filter(id => id !== '' && !/embedding|rerank/i.test(id))
          if (ids.length === 0) return fallback(known, '平台没有返回可用的对话模型')
          return Object.fromEntries(ids.map(id => [id, pricedModel(id, known?.[id])]))
        } catch (error) {
          return fallback(known, `无法读取模型列表：${messageOf(error)}`)
        }
      },
    },
  }

  return hooks
}

/** Keep the last known list, and tell the user why it was kept. */
function fallback(models, reason) {
  const list = models ?? {}
  try {
    Object.defineProperty(list, Symbol.for('magpie.fellBack'), { value: true, enumerable: false, configurable: true })
    Object.defineProperty(list, Symbol.for('magpie.fellBackWhy'), { value: reason, enumerable: false, configurable: true })
  } catch {
    // A frozen list is still a usable answer.
  }
  return list
}

export const _internal = {
  usageOf,
  credentialsOf,
  tokenOf,
  apiKeyOf,
  nextWeeklyReset,
  pointsForModel,
  usdCost,
  PROVIDER,
  MODELS,
}
