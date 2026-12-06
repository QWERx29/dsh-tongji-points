import test from 'node:test'
import assert from 'node:assert/strict'

import {
  IamError,
  createCookieJar,
  createIamClient,
  isSmsChallenge,
  jwtExpiry,
  maskContact,
  readLoginForm,
  readSetCookie,
} from '../lib/iam.mjs'
import { createRouter, htmlResponse, jsonResponse, loginRoutes, makeJwt, redirectResponse } from './helpers.mjs'

const API_ORIGIN = 'https://agi.tongji.edu.cn'

function client(fetchImpl) {
  return createIamClient({ apiOrigin: API_ORIGIN, fetchImpl })
}

test('readLoginForm reads the three values IAM hides in different places', () => {
  const form = readLoginForm(`
    <form id="authen1Form" method="post" action="https://iam.tongji.edu.cn/idp/AuthnEngine?entityId=SYS1&amp;authnLcKey=K1">
      <input type="hidden" name="authnLcKey" value="K1" />
      <script>$("#spAuthChainCode1").val("C1")</script>
    </form>`)
  assert.deepEqual(form, {
    action: 'https://iam.tongji.edu.cn/idp/AuthnEngine?entityId=SYS1&authnLcKey=K1',
    authnLcKey: 'K1',
    chainCode: 'C1',
  })
})

test('readLoginForm returns nothing when the page is not the login form', () => {
  assert.deepEqual(readLoginForm('<html><body>无登录认证用户信息</body></html>'), {
    action: undefined,
    authnLcKey: undefined,
    chainCode: undefined,
  })
})

test('jwtExpiry reads exp without verifying the signature', () => {
  const token = makeJwt({}, { expiresInSeconds: 120 })
  const exp = jwtExpiry(token)
  assert.equal(typeof exp, 'number')
  assert.ok(exp > Date.now())
  assert.equal(jwtExpiry('not-a-jwt'), undefined)
  assert.equal(jwtExpiry(undefined), undefined)
})

test('maskContact hides phone numbers and addresses', () => {
  assert.equal(maskContact('13800001234'), '138****1234')
  assert.equal(maskContact('student@example.com'), 'st***@example.com')
  assert.equal(maskContact(''), '')
})

test('isSmsChallenge recognises the enhanced-authentication answer', () => {
  assert.equal(isSmsChallenge({ view: 'biometrics' }, ''), true)
  assert.equal(isSmsChallenge({ authList: 'pwd,sms' }, ''), true)
  assert.equal(isSmsChallenge({ loginFailed: 'false' }, ''), false)
  assert.equal(isSmsChallenge(undefined, '需要增强认证'), true)
})

test('createCookieJar keeps cookies per origin', () => {
  const jar = createCookieJar()
  jar.absorb('https://iam.tongji.edu.cn', ['JSESSIONID=abc; Path=/; HttpOnly', 'LANG=zh; Path=/'])
  assert.equal(jar.header('https://iam.tongji.edu.cn'), 'JSESSIONID=abc; LANG=zh')
  assert.equal(jar.header('https://agi.tongji.edu.cn'), '')
  jar.clear()
  assert.equal(jar.header('https://iam.tongji.edu.cn'), '')
})

test('readSetCookie reads every Set-Cookie value', () => {
  const headers = new Headers()
  headers.append('set-cookie', 'a=1; Path=/')
  headers.append('set-cookie', 'b=2; Path=/')
  assert.deepEqual(readSetCookie(headers), ['a=1; Path=/', 'b=2; Path=/'])
})

test('ssoStart walks the IAM flow and returns the JWT', async () => {
  const token = makeJwt({ sub: 'student-1' })
  const router = createRouter(loginRoutes({ token }))

  const outcome = await client(router).ssoStart({ username: 'student-1', password: 'secret-password' })

  assert.equal(outcome.kind, 'token')
  assert.equal(outcome.token, token)

  const posts = router.calls.filter(call => call.method === 'POST')
  assert.equal(posts.length, 2, 'credentials go through ActionAuthChain and AuthnEngine')
  for (const post of posts) {
    assert.match(String(post.headers.cookie ?? ''), /JSESSIONID=abc123/)
  }
  const body = new URLSearchParams(String(posts[0].body))
  assert.equal(body.get('j_username'), 'student-1')
  assert.equal(body.get('j_password'), 'secret-password')
  assert.equal(body.get('j_checkcode'), '请输入验证码')
  assert.equal(body.get('spAuthChainCode'), 'CHAIN-9')
  assert.equal(body.get('authnLcKey'), 'KEY-123')
})

test('ssoStart reports a wrong password', async () => {
  const router = createRouter(loginRoutes({ password: 'the-right-one' }))
  await assert.rejects(
    client(router).ssoStart({ username: 'student-1', password: 'wrong' }),
    error => error instanceof IamError && error.code === 'login-failed' && /账号或密码不正确/.test(error.message),
  )
})

test('ssoStart stops at the SMS challenge without sending a code', async () => {
  const router = createRouter(loginRoutes({ challenge: true }))
  const outcome = await client(router).ssoStart({ username: 'student-1', password: 'secret-password' })

  assert.equal(outcome.kind, 'challenge')
  assert.equal(outcome.challenge.mobile, '13800001234')
  assert.equal(router.calls.filter(call => call.method === 'POST').length, 1, 'no second POST, no SMS')
})

test('ssoStart refuses a login form that belongs to another host', async () => {
  const router = createRouter({
    ...loginRoutes(),
    'GET /idp/authcenter/ActionAuthChain': () =>
      htmlResponse(
        '<form id="authen1Form" action="https://evil.example/steal"><input name="authnLcKey" value="K" /></form>',
      ),
  })
  await assert.rejects(
    client(router).ssoStart({ username: 'student-1', password: 'secret-password' }),
    error => error instanceof IamError && error.code === 'sso' && /不属于同济统一身份认证/.test(error.message),
  )
})

test('silentLogin reuses the IAM session and returns a fresh JWT', async () => {
  const token = makeJwt({ sub: 'student-1' })
  const router = createRouter({
    'GET /api/v1/auth/sso/discover': () =>
      jsonResponse({ code: 200, data: { redirect_url: 'https://iam.tongji.edu.cn/idp/authcenter/ActionAuthChain?entityId=SYS20260057' } }),
    'GET /idp/authcenter/ActionAuthChain': () => redirectResponse(`${API_ORIGIN}/sso/callback?token=${encodeURIComponent(token)}`),
  })

  const fresh = await client(router).silentLogin(createCookieJar())
  assert.equal(fresh, token)
})

test('silentLogin gives up when IAM asks for the form again', async () => {
  const router = createRouter({
    'GET /api/v1/auth/sso/discover': () =>
      jsonResponse({ code: 200, data: { redirect_url: 'https://iam.tongji.edu.cn/idp/authcenter/ActionAuthChain?entityId=SYS20260057' } }),
    'GET /idp/authcenter/ActionAuthChain': () => htmlResponse('<html>login form</html>'),
  })

  assert.equal(await client(router).silentLogin(createCookieJar()), undefined)
})

test('discover surfaces the platform message when SSO is unavailable', async () => {
  const router = createRouter({
    'GET /api/v1/auth/sso/discover': () => jsonResponse({ code: 404, message: 'domain not found' }),
  })
  await assert.rejects(
    client(router).discover(),
    error => error instanceof IamError && error.code === 'sso' && /domain not found/.test(error.message),
  )
})

test('an authorize URL outside HTTPS is refused before anything is fetched', async () => {
  const router = createRouter({
    'GET /api/v1/auth/sso/discover': () =>
      jsonResponse({ code: 200, data: { redirect_url: 'http://iam.tongji.edu.cn/idp/authcenter/ActionAuthChain' } }),
  })
  await assert.rejects(
    client(router).ssoStart({ username: 'a', password: 'b' }),
    error => error instanceof IamError && error.code === 'sso' && /仅支持 HTTPS/.test(error.message),
  )
  assert.equal(router.calls.length, 1, 'only the discover call was made')
})
