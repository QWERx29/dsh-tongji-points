import test from 'node:test'
import assert from 'node:assert/strict'

import { DEFAULT_USD_PER_POINT, pointsForModel, usdCost } from '../pricing.mjs'

test('an unlisted model is billed at the base rate', () => {
  assert.deepEqual(pointsForModel('Some-Model', { basePointsPerMillion: 10 }), {
    input: 10,
    output: 10,
    cacheRead: 10,
  })
})

test('a listed model gives its own points per million tokens', () => {
  const deepseek = pointsForModel('DeepSeek-V4.1-Flash', { basePointsPerMillion: 10 })
  assert.deepEqual(deepseek, { input: 20, output: 80, cacheRead: 0.4 })

  const kimi = pointsForModel('Kimi-K3.1-Pro', { basePointsPerMillion: 10 })
  assert.deepEqual(kimi, { input: 260, output: 1360, cacheRead: 26 })

  const minimax = pointsForModel('MiniMax-M3.1-Flash', { basePointsPerMillion: 10 })
  assert.deepEqual(minimax, { input: 20, output: 80, cacheRead: 2 })

  const glm = pointsForModel('GLM-5.3', { basePointsPerMillion: 10 })
  assert.deepEqual(glm, { input: 160, output: 560, cacheRead: 40 })

  const mimo = pointsForModel('MiMo-V2.6-Pro', { basePointsPerMillion: 10 })
  assert.deepEqual(mimo, { input: 60, output: 120, cacheRead: 0.5 })

  const glmFlash = pointsForModel('GLM-5.3-Flash', { basePointsPerMillion: 10 })
  assert.deepEqual(glmFlash, { input: 16, output: 56, cacheRead: 4.6 })

  const qwenFlash = pointsForModel('Qwen3.8-Flash-Next', { basePointsPerMillion: 10 })
  assert.deepEqual(qwenFlash, { input: 16, output: 54, cacheRead: 1.6 })

  const mimoFlash = pointsForModel('MiMo-V2.6-Flash', { basePointsPerMillion: 10 })
  assert.deepEqual(mimoFlash, { input: 20, output: 40, cacheRead: 0.4 })

  const qwen27b = pointsForModel('Qwen3.8-27B', { basePointsPerMillion: 10 })
  assert.deepEqual(qwen27b, { input: 60, output: 240, cacheRead: 6 })
})

test('an output rate left out follows the input rate', () => {
  const overrides = { 'GLM-5.3': { input: 20 } }
  assert.deepEqual(pointsForModel('GLM-5.3', { basePointsPerMillion: 10, overrides }), {
    input: 20,
    output: 20,
    cacheRead: 20,
  })
})

test('a cache read rate left out follows the input rate', () => {
  const overrides = { 'GLM-5.3': { input: 20, output: 60 } }
  assert.deepEqual(pointsForModel('GLM-5.3', { basePointsPerMillion: 10, overrides }), {
    input: 20,
    output: 60,
    cacheRead: 20,
  })
})

test('a rate is a multiple of the base rate', () => {
  const overrides = { 'Kimi-K3.1-Pro': { rate: 2.5 } }
  assert.deepEqual(pointsForModel('Kimi-K3.1-Pro', { basePointsPerMillion: 10, overrides }), {
    input: 25,
    output: 25,
    cacheRead: 25,
  })
})

test('a missing or broken entry falls back to the base rate', () => {
  assert.deepEqual(pointsForModel('X', { basePointsPerMillion: 10, overrides: { X: null } }), {
    input: 10,
    output: 10,
    cacheRead: 10,
  })
  assert.deepEqual(pointsForModel('X', { basePointsPerMillion: 10, overrides: { X: { input: -1 } } }), {
    input: 10,
    output: 10,
    cacheRead: 10,
  })
})

test('points become US$ per million tokens at the conversion', () => {
  assert.deepEqual(usdCost({ input: 20, output: 80, cacheRead: 0.4 }, DEFAULT_USD_PER_POINT), {
    input: 0.02,
    output: 0.08,
    cache_read: 0.0004,
  })
  assert.deepEqual(usdCost({ input: 10, output: 10, cacheRead: 10 }, 0.002), {
    input: 0.02,
    output: 0.02,
    cache_read: 0.02,
  })
  assert.deepEqual(usdCost({ input: 1, output: 1 }, 0.0001), { input: 0.0001, output: 0.0001 })
})
