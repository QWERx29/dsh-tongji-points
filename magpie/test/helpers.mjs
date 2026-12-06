/**
 * Test helpers: a fetch stand-in that answers the plugin's requests without a
 * network, plus the fixtures both the IAM and the points tests use.
 */

export function makeJwt(payload = {}, { expiresInSeconds = 3600 } = {}) {
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url')
  const header = encode({ alg: 'HS256', typ: 'JWT' })
  const body = encode({ exp: Math.floor(Date.now() / 1000) + expiresInSeconds, ...payload })
  return `${header}.${body}.signature`
}

export function jsonResponse(body, init = {}) {
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: { 'content-type': 'application/json', ...(init.headers ?? {}) },
  })
}

export function htmlResponse(text, init = {}) {
  return new Response(text, {
    status: init.status ?? 200,
    headers: { 'content-type': 'text/html; charset=utf-8', ...(init.headers ?? {}) },
  })
}

export function redirectResponse(location, status = 302) {
  return new Response(null, { status, headers: { location } })
}

/**
 * `routes` maps `"<METHOD> <pathname>"` to a handler `({ url, init, calls })`.
 * Every call is recorded on `router.calls`.
 */
export function createRouter(routes) {
  const calls = []
  const router = async (url, init = {}) => {
    const target = new URL(String(url))
    const method = String(init.method ?? 'GET').toUpperCase()
    calls.push({
      url: target.href,
      path: target.pathname,
      search: target.search,
      method,
      headers: init.headers ?? {},
      body: init.body,
    })
    const route = routes[`${method} ${target.pathname}`]
    if (!route) {
      return new Response(`no route for ${method} ${target.pathname}`, { status: 404 })
    }
    return route({ url: target, init, calls })
  }
  router.calls = calls
  return router
}

export const LOGIN_FORM_HTML = `<!doctype html>
<html><body>
<form id="authen1Form" name="authen1Form" method="post" action="https://iam.tongji.edu.cn/idp/AuthnEngine?entityId=SYS20260057&amp;authnLcKey=KEY-123">
  <input type="hidden" name="authnLcKey" value="KEY-123" />
  <input type="hidden" id="spAuthChainCode1" name="spAuthChainCode" value="" />
  <script>$("#spAuthChainCode1").val("CHAIN-9")</script>
</form>
</body></html>`

/** The IAM + platform routes a successful password login walks. */
export function loginRoutes({ token = makeJwt({ sub: 'student-1' }), password = 'secret-password', challenge = false } = {}) {
  return {
    'GET /api/v1/auth/sso/discover': () =>
      jsonResponse({
        code: 200,
        data: { redirect_url: 'https://iam.tongji.edu.cn/idp/authcenter/ActionAuthChain?entityId=SYS20260057&authnLcKey=KEY-123' },
      }),
    'GET /idp/authcenter/ActionAuthChain': () =>
      htmlResponse(LOGIN_FORM_HTML, { headers: { 'set-cookie': 'JSESSIONID=abc123; Path=/; Secure; HttpOnly' } }),
    'POST /idp/authcenter/ActionAuthChain': ({ init }) => {
      const body = new URLSearchParams(String(init.body ?? ''))
      if (body.get('type') === 'sms') {
        if (body.get('sms_checkcode') !== '123456') {
          return jsonResponse({ loginFailed: 'true', authnErrorTip: '验证码不正确或已过期' })
        }
        return jsonResponse({ loginFailed: 'false' })
      }
      if (challenge) {
        return jsonResponse({ loginFailed: 'true', view: 'biometrics', authList: 'sms', mobile: '13800001234' })
      }
      if (body.get('j_password') !== password) {
        return jsonResponse({ loginFailed: 'true', authErrorTip: '账号或密码不正确' })
      }
      return jsonResponse({ loginFailed: 'false', spAuthChainCode: 'CHAIN-9' })
    },
    'POST /idp/sendCheckCode.do': () => new Response('Successmsg', { status: 200 }),
    'POST /idp/AuthnEngine': () => redirectResponse(`https://agi.tongji.edu.cn/sso/callback?token=${encodeURIComponent(token)}`),
  }
}

/** The platform routes the points reader calls. */
export function pointsRoutes({
  token,
  apiKey,
  plans = [
    {
      id: 7,
      status: 'active',
      expires_at: '2099-01-01T00:00:00Z',
      plan: { name: '每周 1000 积分', included_points: 1000, points_reset_cycle: 'week' },
    },
  ],
  usage = {
    billing_mode: 'points',
    points_included: 1000,
    points_period_used: 187.5,
    points_period_remaining: 812.5,
    next_reset_at: '2026-11-09T10:00:00Z',
    points_reset_cycle: 'week',
  },
  models = ['DeepSeek-V4.1-Flash', 'Qwen3-Embedding'],
} = {}) {
  const bearer = value => `Bearer ${value}`
  const modelKeys = [token, apiKey].filter(Boolean).map(bearer)
  return {
    'GET /api/v1/billing/overview': ({ init }) => {
      if (init.headers?.authorization !== `Bearer ${token}`) {
        return jsonResponse({ code: 401, message: 'Invalid token: token is malformed' }, { status: 401 })
      }
      return jsonResponse({ code: 200, data: { mode: 'subscription', tokens_per_point: 100000 } })
    },
    'GET /api/v1/my-coding-plans': ({ init }) => {
      if (init.headers?.authorization !== `Bearer ${token}`) {
        return jsonResponse({ code: 401, message: 'Invalid token: token is malformed' }, { status: 401 })
      }
      return jsonResponse({ code: 200, data: { list: plans, total: plans.length } })
    },
    'GET /api/v1/my-coding-plans/7/usage': ({ init }) => {
      if (init.headers?.authorization !== `Bearer ${token}`) {
        return jsonResponse({ code: 401, message: 'Invalid token: token is malformed' }, { status: 401 })
      }
      return jsonResponse({ code: 200, data: usage })
    },
    'GET /v1/models': ({ init }) => {
      if (!modelKeys.includes(init.headers?.authorization)) {
        return jsonResponse({ error: { message: 'unauthorized' } }, { status: 401 })
      }
      return jsonResponse({ object: 'list', data: models.map(id => ({ id, object: 'model' })) })
    },
  }
}
