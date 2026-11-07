# dsh-tongji-points

在 DeepSeek Harness 输入框下方显示 [同济 AI 平台](https://agi.tongji.edu.cn) 的积分余额。

- 显示本周期**剩余积分 / 每周额度**、已用积分和进度条
- 点击徽标查看套餐、重置周期与下次重置时间（北京时间）
- 每 5 分钟自动刷新，也可在弹窗中手动刷新
- 每周一 18:00（Asia/Shanghai）重置；实际时间以平台返回的 `next_reset_at` 为准

## 令牌

平台控制台接口（`/api/v1`）使用浏览器登录后的 JWT，而不是 `sk-...` 推理密钥。令牌只写入本机 DSH 凭据库，不会回传到界面。

首次使用：点击输入框下方的「同济积分 · 未连接」，按弹窗提示在浏览器控制台执行

```js
copy(sessionStorage.getItem('access_token'))
```

然后粘贴保存即可。令牌过期后徽标会显示「令牌失效」，重新粘贴新令牌。

## 配置

`cordis.patch.yml` 中的可选项：

| 键 | 默认值 | 说明 |
| --- | --- | --- |
| `baseUrl` | `https://agi.tongji.edu.cn` | 平台地址 |
| `apiPrefix` | `/api/v1` | 控制台接口前缀 |
| `weeklyPoints` | `1000` | 接口未返回额度时的兜底值 |
| `tokensPerPoint` | `100000` | 接口未返回换算率时的兜底值 |
| `tokenRef` | `TONGJI_SESSION_TOKEN` | 凭据库中的键名 |
| `routePath` | `/plugins/tongji-points/api` | 本机同源接口路径 |

## 接口

宿主侧注册同源路由（带同源校验）：

- `GET  /plugins/tongji-points/api/state` — 读取缓存状态（约 60 秒）
- `POST /plugins/tongji-points/api/refresh` — 强制刷新
- `POST /plugins/tongji-points/api/token` — 保存令牌并立即查询
- `DELETE /plugins/tongji-points/api/token` — 清除令牌

数据来源：`GET /api/v1/billing/overview`、`GET /api/v1/my-coding-plans`、`GET /api/v1/my-coding-plans/{id}/usage`。

## 测试

```bash
node test/verify.mjs
```

用本地 mock 覆盖正常查询、未配置、令牌失效、无套餐、跨源拒绝和每周重置时间计算。
