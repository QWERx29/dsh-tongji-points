import test from 'node:test'
import assert from 'node:assert/strict'

import { PointsError, createPointsClient, nextWeeklyReset, normalizeTimestamp, pickPlan } from '../lib/tongji.mjs'
import { createRouter, pointsRoutes } from './helpers.mjs'

const TOKEN = 'test-token-0123456789'
const BASE = 'https://agi.tongji.edu.cn'

function client(fetchImpl) {
  return createPointsClient({ baseUrl: BASE, fetchImpl })
}

test('readPoints reads the active plan and its usage', async () => {
  const router = createRouter(pointsRoutes({ token: TOKEN }))
  const state = await client(router).readPoints(TOKEN)

  assert.equal(state.planName, '每周 1000 积分')
  assert.equal(state.included, 1000)
  assert.equal(state.used, 187.5)
  assert.equal(state.remaining, 812.5)
  assert.equal(state.resetAt, '2026-11-09T10:00:00.000Z')
  assert.equal(state.cycle, 'week')
  assert.equal(state.tokensPerPoint, 100000)
  assert.equal(typeof state.fetchedAt, 'number')
})

test('readPoints sends the JWT as a bearer token', async () => {
  const router = createRouter(pointsRoutes({ token: TOKEN }))
  await client(router).readPoints(TOKEN)
  for (const call of router.calls) {
    assert.equal(call.headers.authorization, `Bearer ${TOKEN}`)
  }
})

test('readPoints reports an invalid token as unauthorized', async () => {
  const router = createRouter(pointsRoutes({ token: TOKEN }))
  await assert.rejects(
    client(router).readPoints('a-different-token'),
    error => error instanceof PointsError && error.code === 'unauthorized' && error.status === 401,
  )
})

test('readPoints reports a missing plan', async () => {
  const router = createRouter(pointsRoutes({ token: TOKEN, plans: [] }))
  await assert.rejects(
    client(router).readPoints(TOKEN),
    error => error instanceof PointsError && error.code === 'no-plan',
  )
})

test('readPoints reports a usage answer without points fields', async () => {
  const router = createRouter(
    pointsRoutes({
      token: TOKEN,
      usage: { billing_mode: 'points', points_reset_cycle: 'week' },
    }),
  )
  await assert.rejects(
    client(router).readPoints(TOKEN),
    error => error instanceof PointsError && error.code === 'shape',
  )
})

test('readPoints falls back to the configured weekly allowance', async () => {
  const router = createRouter({
    'GET /api/v1/billing/overview': () => new Response('', { status: 500 }),
    'GET /api/v1/my-coding-plans': () =>
      new Response(JSON.stringify({ code: 200, data: { list: [{ id: 3, status: 'active', plan: { name: 'P' } }] } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    'GET /api/v1/my-coding-plans/3/usage': () =>
      new Response(JSON.stringify({ code: 200, data: { points_period_used: 250 } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
  })

  const state = await client(router).readPoints(TOKEN, { weeklyPoints: 1000 })
  assert.equal(state.included, 1000)
  assert.equal(state.used, 250)
  assert.equal(state.remaining, 750)
})

test('pickPlan prefers the active plan with the most included points', () => {
  const now = Date.parse('2026-11-06T00:00:00Z')
  const plans = [
    { id: 1, status: 'expired', plan: { included_points: 5000 } },
    { id: 2, status: 'active', plan: { included_points: 200 } },
    { id: 3, status: 'active', expires_at: '2026-11-01T00:00:00Z', plan: { included_points: 9000 } },
    { id: 4, status: 'active', plan: { included_points: 1000 } },
  ]
  assert.equal(pickPlan(plans, now).id, 4)
})

test('normalizeTimestamp accepts ISO strings and epoch values', () => {
  assert.equal(normalizeTimestamp('2026-11-09T10:00:00Z'), '2026-11-09T10:00:00.000Z')
  assert.equal(normalizeTimestamp(1794304800), new Date(1794304800 * 1000).toISOString())
  assert.equal(normalizeTimestamp(1794304800000), new Date(1794304800000).toISOString())
  assert.equal(normalizeTimestamp(''), undefined)
  assert.equal(normalizeTimestamp(null), undefined)
})

test('nextWeeklyReset is Monday 18:00 Beijing', () => {
  assert.equal(nextWeeklyReset(Date.parse('2026-11-09T09:30:00Z')), '2026-11-09T10:00:00.000Z')
  assert.equal(nextWeeklyReset(Date.parse('2026-11-09T11:00:00Z')), '2026-11-16T10:00:00.000Z')
  assert.equal(nextWeeklyReset(Date.parse('2026-11-06T00:00:00Z')), '2026-11-09T10:00:00.000Z')
})
