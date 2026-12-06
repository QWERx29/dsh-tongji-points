# dsh-tongji-points

在 DeepSeek Harness 输入框下方显示 [同济 AI 平台](https://agi.tongji.edu.cn) 的积分余额。

- 显示本周期**剩余积分 / 每周额度**、已用积分和进度条
- 点击徽标查看套餐、重置周期与下次重置时间（北京时间）
- 每 5 分钟自动刷新，也可在弹窗中手动刷新
- 每周一 18:00（Asia/Shanghai）重置；实际时间以平台返回的 `next_reset_at` 为准

## 登录与续期

平台控制台接口（`/api/v1`）使用浏览器登录后的 JWT，而不是 `sk-...` 推理密钥。JWT 有有效期，直接粘贴令牌时过期后必须重新获取。插件提供两种登录方式：

### 统一身份认证（推荐，自动续期）

在弹窗的「统一身份认证」页填入学号 / 工号和密码。插件会走与浏览器相同的 OAuth2 流程：

```text
sso/discover → iam.tongji.edu.cn 登录页 → 双 POST 提交凭据 → /sso/callback?token=<JWT>
```

令牌过期时自动重新登录，不再需要手动复制 `access_token`。若账号触发了 IAM 的短信二次认证：

- 插件会自动下发一次短信，并在弹窗中显示验证码输入框（手机号会脱敏）。
- 输入验证码即可继续；验证码约 170 秒内有效，可重新发送。
- 验证码过期后不会每 5 分钟重复发短信，需点「重新登录」再试。

账号密码只写入本机 DSH 凭据库（由 DSH 管理），不会回传到界面或网络。**凭据文件本身不是加密存储，请只在个人设备上使用。**

插件还会在内存中保留 IAM 会话 Cookie。若 IAM 会话仍有效，令牌续期可以静默完成，不重复提交密码或短信验证码；DSH 重启后内存会话丢失，需要重新走一次登录。

### 手动令牌

如果不想保存账号密码，仍可在「手动令牌」页粘贴浏览器控制台里的 JWT：

```js
copy(sessionStorage.getItem('access_token'))
```

手动令牌过期后徽标会显示「令牌失效」，需要重新粘贴。保存手动令牌会关闭账号自动续期；反过来，保存账号会清除已保存的手动令牌。

## 配置

`cordis.patch.yml` 中的可选项：

| 键 | 默认值 | 说明 |
| --- | --- | --- |
| `baseUrl` | `https://agi.tongji.edu.cn` | 平台地址；账号自动登录仅支持该官方地址 |
| `apiPrefix` | `/api/v1` | 控制台接口前缀 |
| `weeklyPoints` | `1000` | 接口未返回额度时的兜底值 |
| `tokensPerPoint` | `100000` | 接口未返回换算率时的兜底值 |
| `tokenRef` | `TONGJI_SESSION_TOKEN` | 手动令牌在凭据库中的键名 |
| `routePath` | `/plugins/tongji-points/api` | 本机同源接口路径 |

账号记录使用凭据库中的 `tongji-points/account`（`kind: grant`）。

## 接口

宿主侧注册同源路由（带同源校验）：

- `GET  /plugins/tongji-points/api/state` — 读取缓存状态（约 60 秒）
- `POST /plugins/tongji-points/api/refresh` — 强制刷新
- `POST /plugins/tongji-points/api/account` — 保存统一身份认证账号并登录
- `DELETE /plugins/tongji-points/api/account` — 退出账号
- `POST /plugins/tongji-points/api/login` — 用已保存的账号重新登录
- `POST /plugins/tongji-points/api/code` — 提交短信验证码
- `POST /plugins/tongji-points/api/code/resend` — 重新发送短信验证码
- `POST /plugins/tongji-points/api/token` — 保存手动令牌并立即查询
- `DELETE /plugins/tongji-points/api/token` — 清除手动令牌

数据来源：`GET /api/v1/billing/overview`、`GET /api/v1/my-coding-plans`、`GET /api/v1/my-coding-plans/{id}/usage`；账号模式额外使用 `GET /api/v1/auth/sso/discover` 和同济统一身份认证页面。

## 测试

```bash
node test/verify.mjs
```

用本地 mock 覆盖正常查询、凭据库读取、账号保存 / 切换、未配置、令牌失效、无套餐、跨源拒绝和每周重置时间计算。统一身份认证流程需要真实账号和短信，未纳入本地 mock。

## Magpie 插件

`magpie/` 是同一仓库里的第二个包（`opencode-tongji-auth`），把同济 AI 平台接成 [magpie](https://usemagpie.ai) 的 provider：

- 模型请求用 `sk-...` 推理密钥；统一身份认证（或粘贴控制台令牌）只用来查积分，令牌到期自动续期
- 平台模型以 `tongji/<模型 id>` 的形式给所有 agent 使用
- 每个模型带积分计费，按 1 积分 = $0.001 折算成 magpie 的 `cost`，可用于 `cheap` / `free-cheap` 路由
- 套餐积分报成账户的「本周积分」用量窗口，显示在账户卡片、`magpie quota` 和 `GET /v1/magpie/quotas`

```sh
magpie plugin add ./magpie
```

登录方式、配置项和限制见 [magpie/README.md](magpie/README.md)；测试用 `node magpie/test/run.mjs`（54 项，全部本地 mock，不联网）。DSH 侧插件与 Magpie 插件各自独立，互不影响。
