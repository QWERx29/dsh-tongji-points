/**
 * Tongji unified identity (IAM) OAuth2 flow, over the Web Fetch API.
 *
 * The flow is the same one the browser walks:
 *
 *   GET  {apiOrigin}/api/v1/auth/sso/discover?domain=tongji
 *   GET  <redirect_url>                          -> IAM login form
 *   POST <iam>/idp/authcenter/ActionAuthChain    -> credential check (ajax)
 *   POST <iam>/idp/AuthnEngine                   -> redirect chain
 *   GET  {apiOrigin}/sso/callback?token=<JWT>    -> the console JWT
 *
 * Two details are specific to this IAM deployment and are kept in one place:
 * credentials go through two POSTs (ActionAuthChain first, then AuthnEngine),
 * and `j_checkcode` must echo the prompt text when no captcha is shown.
 *
 * This module is shared by the plugin and its tests. It never imports Node
 * built-ins: Magpie runs plugins on Bun, and the tests run on Node.
 */

export const IAM_ORIGIN = 'https://iam.tongji.edu.cn'
export const IAM_ENTITY_ID = 'SYS20260057'
export const IAM_LOGIN_FIELD_CHECKCODE = '请输入验证码'
export const SMS_CURRENT_AUTH = 'urn_oasis_names_tc_SAML_2.0_ac_classes_SMSUsernamePassword'
export const SSO_DOMAIN = 'tongji'
export const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36'

const MAX_SSO_HOPS = 10
const DEFAULT_TIMEOUT_MS = 15_000

export class IamError extends Error {
  constructor(code, message, status = 0) {
    super(message)
    this.name = 'IamError'
    this.code = code
    this.status = status
  }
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
export function readLoginForm(html) {
  return {
    action: pick(html, /id="authen1Form"[\s\S]*?action=['"]([^'"]+)['"]/),
    authnLcKey: pick(html, /name=["']authnLcKey["'][^>]*value=['"]([^'"]+)['"]/),
    chainCode: pick(html, /\$\("#spAuthChainCode1"\)\.val\(['"]([^'"]+)['"]\)/),
  }
}

export function isSmsChallenge(body, text) {
  if (body && typeof body === 'object') {
    const view = String(body.view ?? '')
    if (view === 'biometrics' || view === '4') return true
    const list = String(body.authList ?? '')
    if (list.split(',').includes('sms')) return true
  }
  return typeof text === 'string' && text.includes('增强认证')
}

export function maskContact(value) {
  if (typeof value !== 'string' || value === '') return ''
  if (/^\d{11}$/.test(value)) return `${value.slice(0, 3)}****${value.slice(-4)}`
  if (/^\d{6,}$/.test(value)) return `${value.slice(0, 3)}****${value.slice(-2)}`
  const at = value.indexOf('@')
  if (at > 1) return `${value.slice(0, 2)}***${value.slice(at)}`
  return value
}

/** Decode a JWT's `exp` (ms) without verifying the signature; the server does that. */
export function jwtExpiry(token) {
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

export function createCookieJar() {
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
 * `Set-Cookie` is not a normal header: read every value when the runtime
 * exposes getSetCookie(), and fall back to splitting the folded header.
 */
export function readSetCookie(headers) {
  if (typeof headers?.getSetCookie === 'function') {
    const values = headers.getSetCookie()
    if (values.length > 0) return values
  }
  const folded = headers?.get?.('set-cookie')
  if (!folded) return []
  return folded.split(/,(?=[^;,]+=)/).map(part => part.trim()).filter(Boolean)
}

/**
 * A client for one platform origin.
 *
 * `fetchImpl` exists so tests can answer the requests without a network; it
 * does not weaken the origin allowlist below.
 */
export function createIamClient({
  apiOrigin,
  apiPrefix = '/api/v1',
  iamOrigin = IAM_ORIGIN,
  fetchImpl,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  if (!apiOrigin) throw new Error('createIamClient needs apiOrigin')
  const doFetch = fetchImpl ?? fetch
  const ssoCallback = new URL('/sso/callback', apiOrigin)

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

  function timeoutSignal(signal) {
    const timeout = AbortSignal.timeout(timeoutMs)
    return signal ? AbortSignal.any([signal, timeout]) : timeout
  }

  async function request(jar, url, init = {}) {
    init.signal?.throwIfAborted()
    const target = new URL(url)
    if (target.protocol !== 'https:') throw new IamError('sso', '统一身份认证仅支持 HTTPS')
    if ((target.origin !== iamOrigin && target.origin !== apiOrigin) || target.username || target.password) {
      throw new IamError('sso', `发现不受信任的地址：${target.origin}`)
    }

    const cookie = jar.header(target.origin)
    const headers = {
      'user-agent': USER_AGENT,
      accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
      'accept-language': 'zh-CN,zh;q=0.9',
      ...(cookie ? { cookie } : {}),
      ...init.headers,
    }

    let response
    try {
      response = await doFetch(target.href, {
        method: init.method ?? 'GET',
        headers,
        body: init.body,
        redirect: 'manual',
        signal: timeoutSignal(init.signal),
      })
    } catch (error) {
      if (init.signal?.aborted) throw new IamError('aborted', '请求已取消')
      const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError'
      throw new IamError('network', timedOut ? '统一身份认证请求超时' : `无法连接统一身份认证：${error?.message ?? error}`)
    }

    jar.absorb(target.origin, readSetCookie(response.headers))
    const text = await response.text()
    return {
      url: target.href,
      status: response.status,
      location: response.headers.get('location') ?? undefined,
      text,
    }
  }

  async function discover(signal) {
    const response = await request(
      createCookieJar(),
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
      throw new IamError('sso', payload?.message || `统一身份认证发现失败（HTTP ${response.status}）`)
    }
    return redirectUrl
  }

  async function followToToken(jar, first, signal) {
    let current = first
    for (let hop = 0; current.location && hop < MAX_SSO_HOPS; hop += 1) {
      const target = new URL(current.location, current.url)
      const token = callbackToken(target)
      if (token) return token
      current = await request(jar, target, { signal })
    }
    throw new IamError('sso', `统一身份认证未返回访问令牌（HTTP ${current.status}）`)
  }

  /** Reuse the IAM session cookie to get a fresh JWT without a password. */
  async function silentLogin(jar, signal) {
    const authorize = await discover(signal)
    let current = await request(jar, authorize, { signal })
    for (let hop = 0; hop < MAX_SSO_HOPS; hop += 1) {
      if (current.status >= 300 && current.status < 400 && current.location) {
        const target = new URL(current.location, current.url)
        const token = callbackToken(target)
        if (token) return token
        current = await request(jar, target, { signal })
        continue
      }
      // A 200 means IAM wants the login form again; the session is gone.
      return undefined
    }
    return undefined
  }

  /**
   * Walk the IAM flow with a password. Returns `{ kind: 'token', token, jar }`,
   * or `{ kind: 'challenge', challenge }` when IAM demands an SMS code. No SMS
   * is sent: a plugin sign-in cannot ask for the code afterwards, so the caller
   * turns the challenge into an actionable failure.
   */
  async function ssoStart(account, signal) {
    const authorize = await discover(signal)
    const jar = createCookieJar()
    try {
      let page = await request(jar, authorize, { signal })
      for (let hop = 0; hop < 3 && page.status >= 300 && page.status < 400; hop += 1) {
        if (!page.location) break
        page = await request(jar, new URL(page.location, page.url), { signal })
      }
      if (page.status !== 200) throw new IamError('sso', `打开统一身份认证登录页失败（HTTP ${page.status}）`)

      const form = readLoginForm(page.text)
      if (!form.action || !form.authnLcKey) throw new IamError('sso', '未找到统一身份认证登录表单')
      const action = new URL(form.action, page.url)
      if (new URL(page.url).origin !== iamOrigin || action.origin !== iamOrigin || action.username || action.password) {
        throw new IamError('sso', '登录表单不属于同济统一身份认证')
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
      const referer = `${iamOrigin}/idp/authcenter/ActionAuthChain?entityId=${entityId}&authnLcKey=${form.authnLcKey}`
      const commonHeaders = {
        'content-type': 'application/x-www-form-urlencoded',
        origin: iamOrigin,
        referer,
      }

      const ajax = await request(
        jar,
        `${iamOrigin}/idp/authcenter/ActionAuthChain?authnLcKey=${encodeURIComponent(form.authnLcKey)}`,
        {
          method: 'POST',
          signal,
          headers: {
            ...commonHeaders,
            'content-type': 'application/x-www-form-urlencoded; charset=UTF-8',
            'x-requested-with': 'XMLHttpRequest',
            accept: '*/*',
          },
          body: payload,
        },
      )
      let ajaxBody
      try {
        ajaxBody = JSON.parse(ajax.text)
      } catch {
        ajaxBody = undefined
      }
      if (ajaxBody?.loginFailed !== 'false' && ajaxBody?.loginFailed !== false) {
        if (isSmsChallenge(ajaxBody, ajax.text)) {
          return {
            kind: 'challenge',
            challenge: {
              jar,
              username: account.username,
              entityId,
              authnLcKey: form.authnLcKey,
              chainCode: ajaxBody?.spAuthChainCode ?? form.chainCode ?? '',
              mobile: typeof ajaxBody?.mobile === 'string' ? ajaxBody.mobile : '',
              email: typeof ajaxBody?.email === 'string' ? ajaxBody.email : '',
            },
          }
        }
        throw new IamError(
          'login-failed',
          ajaxBody?.loginFailed === 'true' ? '账号或密码不正确' : ajax.text.slice(0, 200) || `统一身份认证失败（HTTP ${ajax.status}）`,
        )
      }

      const submit = await request(jar, action, { method: 'POST', headers: commonHeaders, body: payload, signal })
      return { kind: 'token', token: await followToToken(jar, submit, signal), jar }
    } catch (error) {
      jar.clear()
      throw error
    }
  }

  /**
   * Ask IAM to send the SMS code for a challenge. Returns `undefined` when the
   * code went out, or the reason it did not.
   */
  async function sendSmsCode(challenge, signal) {
    const body = new URLSearchParams({
      j_username: challenge.username,
      authenFlag: '',
      type: 'sms',
    }).toString()
    let response
    try {
      response = await request(challenge.jar, `${iamOrigin}/idp/sendCheckCode.do`, {
        method: 'POST',
        signal,
        headers: {
          'content-type': 'application/x-www-form-urlencoded; charset=UTF-8',
          'x-requested-with': 'XMLHttpRequest',
          accept: '*/*',
          origin: iamOrigin,
          referer: `${iamOrigin}/idp/authcenter/ActionAuthChain?entityId=${challenge.entityId || IAM_ENTITY_ID}&authnLcKey=${challenge.authnLcKey}`,
        },
        body,
      })
    } catch (error) {
      if (signal?.aborted || error?.code === 'aborted') throw error
      return error?.message ?? String(error)
    }
    if (response.status !== 200) return `HTTP ${response.status}`
    if (/TooFast|过于频繁/i.test(response.text)) return '验证码发送过于频繁，请稍后再试'
    if (!/Successmsg|success/i.test(response.text)) return response.text.slice(0, 200) || '未知错误'
    return undefined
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
    const chainUrl = `${iamOrigin}/idp/authcenter/ActionAuthChain?authnLcKey=${encodeURIComponent(authnLcKey)}&doBiomAuth=1`
    const entityId = challenge.entityId || IAM_ENTITY_ID
    const headers = {
      'content-type': 'application/x-www-form-urlencoded',
      origin: iamOrigin,
      referer: `${iamOrigin}/idp/authcenter/ActionAuthChain?entityId=${entityId}&authnLcKey=${authnLcKey}`,
    }

    const check = await request(jar, chainUrl, {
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
      throw new IamError('sms-invalid', `验证码校验响应无法解析（HTTP ${check.status}）`)
    }
    const passed = answer && (answer.loginFailed === 'false' || answer.loginFailed === false || answer.loginFailed === undefined)
    if (check.status !== 200 || !passed) {
      const tip = answer?.authnErrorTip || answer?.loginFailed || ''
      if (/验证码|错误|过期|不正确/.test(tip)) {
        throw new IamError('sms-invalid', `短信验证码不正确或已过期：${tip}`)
      }
      throw new IamError('sms-invalid', tip || `验证码校验失败（HTTP ${check.status}）`)
    }

    const submit = await request(
      jar,
      `${iamOrigin}/idp/AuthnEngine?currentAuth=${encodeURIComponent(SMS_CURRENT_AUTH)}&authnLcKey=${encodeURIComponent(authnLcKey)}&entityId=${entityId}`,
      { method: 'POST', headers, body: payload, signal },
    )
    return followToToken(jar, submit, signal)
  }

  return { discover, ssoStart, silentLogin, callbackToken, sendSmsCode, ssoFinish }
}
