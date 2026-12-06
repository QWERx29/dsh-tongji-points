/**
 * End-to-end check for the host half against a local mock of the Tongji API.
 * Run: node test/verify.mjs
 */
import http from 'node:http'
import { Readable } from 'node:stream'
import { apply, nextWeeklyReset } from '../index.js'

function json(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) })
  res.end(body)
}

const state = {
  list: [
    {
      id: 7,
      status: 'active',
      expires_at: '2099-01-01T00:00:00Z',
      plan: { name: '每周 1000 积分', included_points: 1000, points_reset_cycle: 'week' },
    },
  ],
  usage: {
    billing_mode: 'points',
    points_included: 1000,
    points_period_used: 187.5,
    points_period_remaining: 812.5,
    next_reset_at: '2026-11-09T10:00:00Z',
    points_reset_cycle: 'week',
  },
}

const GOOD = 'test-token-0123456789'
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost')
  if (req.headers.authorization !== `Bearer ${GOOD}`) {
    json(res, 401, { code: 401, message: 'Invalid token: token is malformed' })
    return
  }
  if (url.pathname === '/api/v1/billing/overview') {
    json(res, 200, { code: 200, data: { mode: 'subscription', tokens_per_point: 100000 } })
    return
  }
  if (url.pathname === '/api/v1/my-coding-plans') {
    json(res, 200, { code: 200, data: { list: state.list, total: state.list.length } })
    return
  }
  if (url.pathname === '/api/v1/my-coding-plans/7/usage') {
    json(res, 200, { code: 200, data: state.usage })
    return
  }
  json(res, 404, { message: '404 page not found' })
})

await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const baseUrl = `http://127.0.0.1:${server.address().port}`

function mount(extra = {}, ctxExtra = {}) {
  const routes = []
  const ctx = {
    get() { return undefined },
    effect(fn) { return fn() },
    webServer: { register(route) { routes.push(route); return () => {} } },
    ...ctxExtra,
  }
  apply(ctx, { baseUrl, weeklyPoints: 1000, ...extra })
  if (!routes[0]?.handler) throw new Error('route not registered')
  return routes[0].handler
}

function call(handler, method, path, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? [] : [Buffer.from(JSON.stringify(body))]
    const req = Readable.from(payload)
    req.method = method
    req.url = path
    req.headers = { host: '127.0.0.1:9670', origin: 'http://127.0.0.1:9670', ...headers }
    let status = 0
    let text = ''
    const res = {
      writeHead(code) { status = code },
      end(chunk) {
        text += chunk ? String(chunk) : ''
        try {
          resolve({ status, json: JSON.parse(text) })
        } catch (error) {
          reject(error)
        }
      },
    }
    Promise.resolve(handler(req, res)).catch(reject)
  })
}

const failures = []
function check(name, condition, detail) {
  if (condition) {
    console.log(`ok   ${name}`)
  } else {
    failures.push(name)
    console.log(`FAIL ${name}${detail === undefined ? '' : ` -> ${JSON.stringify(detail)}`}`)
  }
}

const handler = mount({ token: GOOD })

// 1. Happy path.
const first = await call(handler, 'GET', '/plugins/tongji-points/api/state')
check('state status 200', first.status === 200)
check('state ok', first.json.ok === true, first.json)
check('included 1000', first.json.included === 1000, first.json.included)
check('used 187.5', first.json.used === 187.5, first.json.used)
check('remaining 812.5', first.json.remaining === 812.5, first.json.remaining)
check('resetAt from server', first.json.resetAt === '2026-11-09T10:00:00.000Z', first.json.resetAt)
check('plan name', first.json.planName === '每周 1000 积分', first.json.planName)
check('tokensPerPoint', first.json.tokensPerPoint === 100000, first.json.tokensPerPoint)

// 2. Cached read.
const second = await call(handler, 'GET', '/plugins/tongji-points/api/state')
check('cached fetchedAt stable', second.json.fetchedAt === first.json.fetchedAt)

// 2b. Token from the credential store (no plaintext token config).
const store = new Map([['TONGJI_SESSION_TOKEN', GOOD]])
const storeHandler = mount({}, {
  credentials: {
    async resolve(ref) {
      const value = store.get(ref)
      return value === undefined ? undefined : { value, source: 'file' }
    },
    async describe(ref) {
      return { configured: store.has(ref), writable: true }
    },
    async set(ref, value) {
      store.set(ref, value)
    },
    async unset(ref) {
      store.delete(ref)
    },
  },
})
const stored = await call(storeHandler, 'GET', '/plugins/tongji-points/api/state')
check('credential store token', stored.json.ok === true, stored.json)
check('credential store remaining', stored.json.remaining === 812.5, stored.json.remaining)
const written = await call(storeHandler, 'POST', '/plugins/tongji-points/api/token', { token: GOOD })
check('credential store write', written.json.saved === true && written.json.ok === true, written.json)

// 2c. Account mode: credentials are written as a grant record and the host
// reports the account (the mock baseUrl is HTTP, so SSO itself is unavailable).
const accountStore = new Map()
const accountCredentials = {
  async resolve(ref) {
    const value = accountStore.get(ref)
    return value === undefined ? undefined : { value, source: 'file' }
  },
  async set(ref, value) {
    accountStore.set(ref, value)
  },
  async unset(ref) {
    accountStore.delete(ref)
  },
  async readRecord(key) {
    return accountStore.get(key)
  },
  async modifyRecord(key, mutate) {
    const next = await mutate(accountStore.get(key))
    if (next !== undefined) accountStore.set(key, next)
    return next
  },
  async deleteRecord(key) {
    accountStore.delete(key)
  },
}
const accountHandler = mount({}, { credentials: accountCredentials })
const accountSaved = await call(accountHandler, 'POST', '/plugins/tongji-points/api/account', {
  username: 'student-1',
  password: 'secret-password',
})
check('account saved flag', accountSaved.json.saved === true, accountSaved.json)
check('account auth mode', accountSaved.json.authMode === 'account', accountSaved.json)
check('account username', accountSaved.json.username === 'student-1', accountSaved.json)
check('account record is grant', accountStore.get('tongji-points/account')?.kind === 'grant', accountStore.get('tongji-points/account'))
check('account record payload', accountStore.get('tongji-points/account')?.payload?.password === 'secret-password')
check('account sso unsupported on http', accountSaved.json.code === 'unsupported', accountSaved.json)
const accountRead = await call(accountHandler, 'GET', '/plugins/tongji-points/api/state')
check('account state cached', accountRead.json.authMode === 'account' && accountRead.json.username === 'student-1', accountRead.json)
const accountLogin = await call(accountHandler, 'POST', '/plugins/tongji-points/api/login')
check('account login path', accountLogin.json.authMode === 'account' && accountLogin.json.code === 'unsupported', accountLogin.json)
const noChallenge = await call(accountHandler, 'POST', '/plugins/tongji-points/api/code', { code: '123456' })
check('no sms challenge', noChallenge.json.code === 'no-challenge', noChallenge.json)
const noResend = await call(accountHandler, 'POST', '/plugins/tongji-points/api/code/resend')
check('no sms challenge resend', noResend.json.code === 'no-challenge', noResend.json)
const badAccount = await call(accountHandler, 'POST', '/plugins/tongji-points/api/account', { username: '', password: 'x' })
check('account validation', badAccount.json.code === 'invalid', badAccount.json)

// 2d. Saving a manual token switches away from account mode.
const tokenAfterAccount = await call(accountHandler, 'POST', '/plugins/tongji-points/api/token', { token: GOOD })
check('token mode ok', tokenAfterAccount.json.ok === true && tokenAfterAccount.json.authMode === 'token', tokenAfterAccount.json)
check('account record removed by token', accountStore.has('tongji-points/account') === false)
const accountGone = await call(accountHandler, 'GET', '/plugins/tongji-points/api/state')
check('state stays token mode', accountGone.json.authMode === 'token', accountGone.json)
const accountDelete = await call(accountHandler, 'DELETE', '/plugins/tongji-points/api/account')
check('account delete keeps token', accountDelete.json.removed === true && accountDelete.json.ok === true, accountDelete.json)
const loginWithoutAccount = await call(accountHandler, 'POST', '/plugins/tongji-points/api/login')
check('login without account', loginWithoutAccount.json.code === 'unconfigured', loginWithoutAccount.json)

// 3. Unauthorized token.
const badHandler = mount({ token: 'wrong-token-0123456789' })
const bad = await call(badHandler, 'GET', '/plugins/tongji-points/api/state')
check('bad token not ok', bad.json.ok === false, bad.json)
check('bad token code', bad.json.code === 'unauthorized', bad.json)

// 4. No token configured.
const emptyHandler = mount()
const empty = await call(emptyHandler, 'GET', '/plugins/tongji-points/api/state')
check('unconfigured', empty.json.code === 'unconfigured', empty.json)

// 5. Empty plan list -> no-plan.
state.list = []
const noPlan = await call(handler, 'POST', '/plugins/tongji-points/api/refresh')
check('no-plan code', noPlan.json.ok === false && noPlan.json.code === 'no-plan', noPlan.json)
state.list = [
  {
    id: 7,
    status: 'active',
    expires_at: '2099-01-01T00:00:00Z',
    plan: { name: '每周 1000 积分', included_points: 1000, points_reset_cycle: 'week' },
  },
]

// 6. Token write path with no credential service -> unsupported.
const unsupported = await call(handler, 'POST', '/plugins/tongji-points/api/token', { token: GOOD })
check('no credential store', unsupported.json.code === 'unsupported', unsupported.json)

// 7. Reject malformed token.
const malformed = await call(handler, 'POST', '/plugins/tongji-points/api/token', { token: 'short' })
check('malformed token rejected', malformed.json.code === 'invalid', malformed.json)

// 8. Cross-origin fence.
const fenced = await call(handler, 'GET', '/plugins/tongji-points/api/state', undefined, { origin: 'http://evil.example' })
check('cross-origin 403', fenced.status === 403, fenced.status)

// 9. Weekly reset math: Monday 18:00 Beijing.
const mondayBefore = Date.parse('2026-11-09T09:30:00Z') // Mon 17:30 Beijing
check('reset later today', nextWeeklyReset(mondayBefore) === '2026-11-09T10:00:00.000Z', nextWeeklyReset(mondayBefore))
const mondayAfter = Date.parse('2026-11-09T11:00:00Z') // Mon 19:00 Beijing
check('reset next week', nextWeeklyReset(mondayAfter) === '2026-11-16T10:00:00.000Z', nextWeeklyReset(mondayAfter))

server.close()

if (failures.length > 0) {
  console.error(`\n${failures.length} check(s) failed`)
  process.exit(1)
}
console.log('\nall checks passed')
