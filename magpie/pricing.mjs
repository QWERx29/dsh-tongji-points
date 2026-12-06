/**
 * The Tongji AI platform's billing, as points per million tokens.
 *
 * The platform bills a weekly points allowance, and each model has its own
 * rate. The pricing page gives three numbers per model:
 *
 *   输入             input
 *   输入（缓存命中）  cacheRead
 *   输出             output
 *
 * Magpie weighs models by US$ per million tokens (`cost`), and its `cheap` /
 * `free-cheap` routing sorts by that price, so these points are turned into
 * dollars at `usdPerPoint` (0.001 by default: 1000 points = US$1).
 *
 * A model that is not listed is billed at the base rate: one point per
 * `tokens_per_point` tokens (100000 by default, so 10 points per million) for
 * input, output and cache reads alike.
 */
export const POINTS_PER_MILLION = {
  // 输入 / 输入（缓存命中）/ 输出，积分 / 百万 tokens
  'DeepSeek-V4.1-Flash': { input: 20, cacheRead: 0.4, output: 80 },
  'Kimi-K3.1-Pro': { input: 260, cacheRead: 26, output: 1360 },
  'MiniMax-M3.1-Flash': { input: 20, cacheRead: 2, output: 80 },
  'GLM-5.3': { input: 160, cacheRead: 40, output: 560 },
  'GLM-5.3-Flash': { input: 16, cacheRead: 4.6, output: 56 },
  'MiMo-V2.6-Pro': { input: 60, cacheRead: 0.5, output: 120 },
  'MiMo-V2.6-Flash': { input: 20, cacheRead: 0.4, output: 40 },
  'Qwen3.8-Flash-Next': { input: 16, cacheRead: 1.6, output: 54 },
  'Qwen3.8-27B': { input: 60, cacheRead: 6, output: 240 },
}

export const DEFAULT_USD_PER_POINT = 0.001

function positive(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

/**
 * Points a model spends per million tokens.
 *
 * `overrides` is the plugin option `pricing`: `{ "<model id>": { input, cacheRead, output } }`
 * in points per million tokens, or `{ "<model id>": { rate } }` as a multiple
 * of the base rate. It wins over the table above.
 */
export function pointsForModel(id, { basePointsPerMillion = 10, overrides } = {}) {
  const entry = overrides?.[id] ?? POINTS_PER_MILLION[id]
  if (!entry || typeof entry !== 'object') {
    return { input: basePointsPerMillion, output: basePointsPerMillion, cacheRead: basePointsPerMillion }
  }
  if (positive(entry.rate)) {
    return {
      input: basePointsPerMillion * entry.rate,
      output: basePointsPerMillion * entry.rate,
      cacheRead: basePointsPerMillion * entry.rate,
    }
  }
  const input = positive(entry.input) ? entry.input : basePointsPerMillion
  const output = positive(entry.output) ? entry.output : input
  const cacheRead = positive(entry.cacheRead) ? entry.cacheRead : input
  return { input, output, cacheRead }
}

/** Points as magpie's `cost`: US$ per million tokens. */
export function usdCost(points, usdPerPoint) {
  const round = value => Math.round(value * 1e6) / 1e6
  return {
    input: round(points.input * usdPerPoint),
    output: round(points.output * usdPerPoint),
    ...(points.cacheRead === undefined ? {} : { cache_read: round(points.cacheRead * usdPerPoint) }),
  }
}
