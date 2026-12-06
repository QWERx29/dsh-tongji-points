import test from 'node:test'
import assert from 'node:assert/strict'

import * as pluginModule from '../index.mjs'
import { TongjiAuthPlugin, _internal } from '../index.mjs'
import { createRouter, loginRoutes, makeJwt, pointsRoutes } from './helpers.mjs'

const BASE = 'https://agi.tongji.edu.cn'
const TOKEN = makeJwt({ sub: 'student-1' })
const SAVED = {
  type: 'oauth',
  access: TOKEN,
  refresh: JSON.stringify({ username: 'student-1', password: 'secret-password' }),
  expires: Date.now() + 3_600_000,
  accountId: 'student-1',
  username: 'student-1',
  apiKey: 'sk-inference-key',
}

function routerFor(overrides = {}) {
  return createRouter({
    ...loginRoutes({ token: TOKEN }),
    ...pointsRoutes({ token: TOKEN, apiKey: 'sk-inference-key' }),
    ...overrides,
  })
}

async function makePlugin(options = {}) {
  const router = routerFor(options.routes)
  const hooks = await TongjiAuthPlugin({}, { baseUrl: BASE, fetchImpl: router, ...options.plugin })
  return { hooks, router }
}

test('the module exports exactly one plugin function', () => {
  const exported = Object.entries(pluginModule).filter(([, value]) => typeof value === 'function')
  assert.deepEqual(exported.map(([name]) => name), ['TongjiAuthPlugin'])
})

test('config declares the tongji provider and leaves an existing one alone', async () => {
  const { hooks } = await makePlugin()
  const cfg = {}
  await hooks.config(cfg)
  assert.equal(cfg.provider.tongji.name, '同济 AI 平台')
  assert.equal(cfg.provider.tongji.api, `${BASE}/v1`)
  assert.equal(cfg.provider.tongji.npm, '@ai-sdk/openai-compatible')
  assert.ok(cfg.provider.tongji.models['DeepSeek-V4.1-Flash'])

  const existing = { provider: { tongji: { name: 'Tongji', api: 'https://example.test/v1', models: {} } } }
  await hooks.config(existing)
  assert.equal(existing.provider.tongji.name, 'Tongji', 'a provider the user already configured wins')
})

test('models carry their points bill as magpie cost', async () => {
  const { hooks } = await makePlugin()
  const cfg = {}
  await hooks.config(cfg)
  // DeepSeek-V4.1-Flash: 20 in, 0.4 cache read, 80 out per million, at US$0.001 a point.
  assert.deepEqual(cfg.provider.tongji.models['DeepSeek-V4.1-Flash'].cost, {
    input: 0.02,
    output: 0.08,
    cache_read: 0.0004,
  })
  assert.equal(cfg.provider.tongji.models['DeepSeek-V4.1-Flash'].tool_call, true)
})

test('the pricing option sets a model own points or a multiple of the base', async () => {
  const { hooks } = await makePlugin({
    plugin: {
      pricing: {
        'GLM-5.3': { input: 20, output: 40 },
        'Kimi-K3.1-Pro': { rate: 3 },
      },
    },
  })
  const cfg = {}
  await hooks.config(cfg)
  const models = cfg.provider.tongji.models
  assert.deepEqual(models['GLM-5.3'].cost, { input: 0.02, output: 0.04, cache_read: 0.02 })
  assert.deepEqual(models['Kimi-K3.1-Pro'].cost, { input: 0.03, output: 0.03, cache_read: 0.03 })
  assert.deepEqual(models['DeepSeek-V4.1-Flash'].cost, { input: 0.02, output: 0.08, cache_read: 0.0004 })
})

test('usdPerPoint scales every price', async () => {
  const { hooks } = await makePlugin({ plugin: { usdPerPoint: 0.002 } })
  const cfg = {}
  await hooks.config(cfg)
  // 20 points in, 0.4 cache read, 80 out at US$0.002 a point.
  assert.deepEqual(cfg.provider.tongji.models['DeepSeek-V4.1-Flash'].cost, {
    input: 0.04,
    output: 0.16,
    cache_read: 0.0008,
  })
})

test('the unified-identity sign-in stores the JWT and the inference key', async () => {
  const { hooks } = await makePlugin()
  const method = hooks.auth.methods[0]
  assert.equal(method.type, 'oauth')
  assert.deepEqual(method.prompts.map(prompt => prompt.key), ['username', 'password', 'apiKey'])

  const start = await method.authorize({
    username: ' student-1 ',
    password: 'secret-password',
    apiKey: 'sk-inference-key',
  })
  // magpie finishes a sign-in only through the callback an authorize returns.
  assert.equal(typeof start.callback, 'function')
  assert.equal(start.method, 'auto')

  const result = await start.callback()
  assert.equal(result.type, 'success')
  assert.equal(result.access, TOKEN)
  assert.equal(result.accountId, 'student-1')
  assert.equal(result.apiKey, 'sk-inference-key')
  assert.deepEqual(JSON.parse(result.refresh), { username: 'student-1', password: 'secret-password' })
  assert.ok(result.expires > Date.now())
})

test('an account that IAM sends through SMS gets a code prompt', async () => {
  const { hooks, router } = await makePlugin({ routes: loginRoutes({ challenge: true }) })
  const result = await hooks.auth.methods[0].authorize({
    username: 'student-1',
    password: 'secret-password',
    apiKey: 'sk-inference-key',
  })

  assert.equal(result.method, 'code')
  assert.match(result.instructions, /短信增强认证/)
  assert.match(result.instructions, /138\*\*\*\*1234/)
  assert.ok(
    router.calls.some(call => call.path === '/idp/sendCheckCode.do'),
    'the plugin asks IAM to send the code',
  )

  const saved = await result.callback('123456')
  assert.equal(saved.type, 'success')
  assert.equal(saved.access, TOKEN)
  assert.equal(saved.accountId, 'student-1')

  const wrong = await result.callback('000000')
  assert.equal(wrong.type, 'failed')
  assert.match(wrong.error, /验证码不正确/)
})

test('a wrong password is reported, not thrown', async () => {
  const { hooks } = await makePlugin({ routes: loginRoutes({ password: 'other' }) })
  const result = await hooks.auth.methods[0].authorize({
    username: 'student-1',
    password: 'nope',
    apiKey: 'sk-inference-key',
  })
  assert.equal(result.type, 'failed')
  assert.match(result.error, /账号或密码不正确/)
})

test('the usage hook reports the weekly points window', async () => {
  const { hooks } = await makePlugin()
  const usage = await hooks.auth.usage(async () => SAVED)

  assert.equal(usage.plan, '每周 1000 积分')
  assert.equal(usage.user, 'student-1')
  assert.equal(usage.windows.length, 1)
  const window = usage.windows[0]
  assert.equal(window.name, '本周积分')
  assert.equal(window.used, 18.8)
  assert.equal(window.amount, 187.5)
  assert.equal(window.limit, 1000)
  assert.equal(window.unit, '积分')
  assert.equal(window.resetsAt, '2026-11-09T10:00:00.000Z')
  assert.equal(window.span, 604800)
  assert.equal(window.display, '187.5 / 1000 积分')
  assert.equal(usage.error, undefined)
})

test('the usage hook marks an expired sign-in', async () => {
  const { hooks } = await makePlugin()
  const expired = { ...SAVED, access: makeJwt({}, { expiresInSeconds: -60 }) }
  const usage = await hooks.auth.usage(async () => expired)
  assert.match(usage.error, /登录令牌已过期/)
  assert.equal(usage.signIn, 'expired')
  assert.deepEqual(usage.windows, [])
})

test('the usage hook reports a refused token and marks the account', async () => {
  const { hooks } = await makePlugin()
  const usage = await hooks.auth.usage(async () => ({ ...SAVED, access: 'a.b.c' }))
  assert.match(usage.error, /登录令牌无效|HTTP 401|接口返回/)
  assert.equal(usage.signIn, 'expired')
})

test('the loader serves the platform with the inference key only', async () => {
  const { hooks } = await makePlugin()
  const loader = await hooks.auth.loader(async () => SAVED)
  assert.equal(loader.baseURL, `${BASE}/v1`)
  assert.equal(loader.apiKey, 'sk-inference-key')

  const withoutKey = await hooks.auth.loader(async () => ({ ...SAVED, apiKey: undefined }))
  assert.deepEqual(withoutKey, {}, 'the sign-in token is not an inference credential')
})

test('signing in without the inference key is refused', async () => {
  const { hooks } = await makePlugin()
  const unified = await hooks.auth.methods[0].authorize({ username: 'student-1', password: 'secret-password' })
  assert.equal(unified.type, 'failed')
  assert.match(unified.error, /sk- 推理密钥/)

  const pasted = await hooks.auth.methods[1].authorize({})
  assert.equal(pasted.type, 'failed')
  assert.match(pasted.error, /sk- 推理密钥/)
})

test('the models hook uses the live list and drops embeddings', async () => {
  const { hooks } = await makePlugin()
  const provider = { models: { 'DeepSeek-V4.1-Flash': { name: 'DeepSeek-V4.1-Flash', tool_call: true } } }
  const models = await hooks.provider.models(provider, { auth: SAVED })
  assert.deepEqual(Object.keys(models).sort(), ['DeepSeek-V4.1-Flash'])
  assert.equal(models['DeepSeek-V4.1-Flash'].tool_call, true)
  assert.deepEqual(models['DeepSeek-V4.1-Flash'].cost, { input: 0.02, output: 0.08, cache_read: 0.0004 })
})

test('the models hook keeps the last list when the platform fails', async () => {
  const { hooks } = await makePlugin({
    routes: {
      'GET /v1/models': () => new Response('boom', { status: 500 }),
    },
  })
  const provider = { models: { 'DeepSeek-V4.1-Flash': { name: 'DeepSeek-V4.1-Flash' } } }
  const models = await hooks.provider.models(provider, { auth: SAVED })
  assert.deepEqual(models, provider.models)
  assert.equal(models[Symbol.for('magpie.fellBack')], true)
  assert.match(models[Symbol.for('magpie.fellBackWhy')], /HTTP 500/)
})

test('the models hook does not ask the platform without an inference key', async () => {
  const { hooks, router } = await makePlugin()
  const provider = { models: { 'DeepSeek-V4.1-Flash': { name: 'DeepSeek-V4.1-Flash' } } }
  const models = await hooks.provider.models(provider, { auth: { ...SAVED, apiKey: undefined } })
  assert.deepEqual(models, provider.models)
  assert.equal(router.calls.some(call => call.path === '/v1/models'), false)
})

test('refresh signs in again from the stored credentials', async () => {
  const { hooks, router } = await makePlugin()
  const before = router.calls.length
  const renewed = await hooks.auth.refresh(SAVED)
  assert.equal(renewed.access, TOKEN)
  assert.ok(renewed.expires > Date.now())
  assert.ok(router.calls.length > before, 'the IAM flow ran again')
})

test('refresh does nothing for a pasted-token account', async () => {
  const { hooks } = await makePlugin()
  const renewed = await hooks.auth.refresh({ type: 'oauth', access: TOKEN })
  assert.equal(renewed, undefined)
})

test('a refused refresh marks the account instead of retrying every 30 seconds', async () => {
  const { hooks } = await makePlugin({ routes: loginRoutes({ password: 'the-right-one' }) })
  await assert.rejects(hooks.auth.refresh(SAVED), error => {
    assert.equal(error.signIn, 'expired')
    assert.match(error.message, /账号或密码不正确/)
    return true
  })
})

test('a refresh that cannot reach IAM is left retryable', async () => {
  const { hooks } = await makePlugin({
    routes: {
      'GET /api/v1/auth/sso/discover': () => {
        throw new Error('network down')
      },
    },
  })
  await assert.rejects(hooks.auth.refresh(SAVED), error => {
    assert.equal(error.signIn, undefined)
    assert.equal(error.code, 'network')
    return true
  })
})

test('the pasted-token method validates the JWT before saving it', async () => {
  const { hooks } = await makePlugin()
  const method = hooks.auth.methods[1]
  assert.equal(method.type, 'oauth')

  const start = await method.authorize({ apiKey: 'sk-inference-key' })
  assert.equal(start.method, 'code')
  assert.match(start.instructions, /sessionStorage/)
  assert.equal(start.url, BASE)

  const saved = await start.callback(TOKEN)
  assert.equal(saved.type, 'success')
  assert.equal(saved.access, TOKEN)
  assert.equal(saved.apiKey, 'sk-inference-key')

  const rejected = await start.callback('not-a-jwt')
  assert.equal(rejected.type, 'failed')

  const refused = await start.callback(makeJwt({}, { expiresInSeconds: 3600 }) + 'x')
  assert.equal(refused.type, 'failed')
})

test('credentialsOf only accepts a JSON pair', () => {
  assert.deepEqual(_internal.credentialsOf(SAVED), { username: 'student-1', password: 'secret-password' })
  assert.equal(_internal.credentialsOf({ access: TOKEN }), undefined)
  assert.equal(_internal.credentialsOf({ refresh: 'not json' }), undefined)
  assert.equal(_internal.credentialsOf({ refresh: JSON.stringify({ username: 'a' }) }), undefined)
})

test('the package resolves the way magpie loads it', async () => {
  const { readFile } = await import('node:fs/promises')
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  const entry = pkg.exports?.['./server'] ?? pkg.main ?? pkg.exports?.['.']
  assert.equal(typeof entry, 'string')

  const mod = await import(new URL(entry, new URL('../package.json', import.meta.url)))
  const plugins = Object.values(mod).filter(value => typeof value === 'function')
  assert.equal(plugins.length, 1, 'magpie calls every exported function as a plugin')

  const hooks = await plugins[0]({ magpie: { options: { baseUrl: BASE }, cardActions: true } })
  assert.deepEqual(Object.keys(hooks).sort(), ['auth', 'config', 'provider'])
  assert.equal(hooks.auth.provider, 'tongji')
  assert.equal(typeof hooks.auth.loader, 'function')
  assert.equal(typeof hooks.auth.usage, 'function')
  assert.equal(typeof hooks.auth.refresh, 'function')
  assert.equal(hooks.auth.methods.length, 2)
  assert.equal(hooks.provider.id, 'tongji')
  assert.equal(typeof hooks.provider.models, 'function')
})
