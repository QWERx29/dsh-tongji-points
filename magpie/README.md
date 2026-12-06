# opencode-tongji-auth

把 [同济 AI 平台](https://agi.tongji.edu.cn) 接入 [magpie](https://usemagpie.ai) 的 provider 插件。

- **登录**：同济统一身份认证（学号 / 工号 + 密码），令牌过期时自动续期；也可粘贴浏览器里的控制台令牌。
- **模型**：`GET /v1/models` 的实时列表；读不到时保留上一次的列表，并在账户下说明原因。
- **积分**：`auth.usage` 把套餐积分报成一个「本周积分」窗口，出现在账户用量卡、`magpie quota` 和 `GET /v1/magpie/quotas`。

## 安装

从本仓库目录加载：

```sh
magpie plugin add ./magpie
```

在 magpie 里也可以走 Plugins → Add a plugin，把 `magpie/` 这个文件夹给它。发布到 npm 之后可以直接 `magpie plugin add opencode-tongji-auth`。

装好后在 Plugins 里登录，模型以 `tongji/<模型 id>` 的形式给所有 agent 使用。

## 两个凭据，各管一件事

平台的接口分两套，插件也把它们分开用：

| 凭据 | 用途 | 失效时 |
| --- | --- | --- |
| `sk-...` 推理密钥 | **模型请求**（`/v1/chat/completions`），所有实际工作都走它 | 平台吊销后要重新填 |
| 控制台 JWT（统一身份认证登录得到） | **只用来查积分**（`/api/v1/...`） | 自动续期，续不上时提示重新登录 |

所以登录时必须填 `sk-` 推理密钥；JWT 只是为了让积分窗口有数据。插件不会拿 JWT 去请求模型。

## 登录方式

### 统一身份认证（推荐，自动续期）

依次填写学号 / 工号、统一身份认证密码、`sk-` 推理密钥。插件走与浏览器相同的 OAuth2 流程：

```text
sso/discover → iam.tongji.edu.cn 登录页 → 双 POST 提交凭据 → /sso/callback?token=<JWT>
```

JWT 快到期时 magpie 调用 `auth.refresh` 续期：先复用内存里的 IAM 会话 Cookie，失效了再用保存的密码登录一次。DSH / magpie 重启后内存会话丢失，续期会重新提交一次密码。

账号若触发 IAM 的短信增强认证，插件会自动下发一次验证码，并在 magpie 里弹出验证码输入框（手机号脱敏），输入即可完成登录。续期时如果又碰到短信验证，插件不会自己发码，而是把账户标记为「需要重新登录」，点一次登录即可。

### 粘贴控制台令牌

不想保存密码时用这个。在浏览器登录平台后，打开开发者工具 Console：

```js
copy(sessionStorage.getItem('access_token'))
```

把复制到的 JWT 粘贴进去，同时填 `sk-` 推理密钥。手动令牌不会自动续期，过期后需要重新粘贴。

凭据保存在 magpie 的 `plugin-auth.json`（权限 600，**明文**），只在个人设备上使用。

## 与已有的 tongji provider 共存

如果 magpie 里已经手填过一个 `tongji` provider（只填了 `sk-...`），插件不会覆盖它：`config` 钩子只在没有同名 provider 时才写入默认值，账户挂在同一个 provider 下。想完全交给插件管理，把原来那条删掉、重新登录即可；留着的话，原来的 API key 会作为另一个账户继续可用。

登录时填的推理密钥可以和已有的那把是同一个，插件把它存在自己的账户里，模型请求直接用，不必依赖另一条 provider 配置。

## 积分窗口

| 字段 | 来源 |
| --- | --- |
| `name` | 固定「本周积分」 |
| `used` | 已用积分 ÷ 套餐额度，百分比 |
| `amount` / `limit` / `unit` | 已用积分 / 套餐额度 / 积分 |
| `resetsAt` | 平台返回的 `next_reset_at`，缺失时按每周一 18:00（Asia/Shanghai）推算 |
| `span` | 7 天 |

数据来源：`GET /api/v1/billing/overview`、`GET /api/v1/my-coding-plans`、`GET /api/v1/my-coding-plans/{id}/usage`。读到的结果缓存 60 秒，magpie 定期刷新用量时不会反复打平台。

## 配置

```sh
magpie plugin options tongji '{"weeklyPoints": 1000}'
```

| 键 | 默认值 | 说明 |
| --- | --- | --- |
| `baseUrl` | `https://agi.tongji.edu.cn` | 平台地址；密码登录只对该官方地址开放 |
| `apiPrefix` | `/api/v1` | 控制台接口前缀 |
| `weeklyPoints` | `1000` | 接口未返回额度时的兜底值 |
| `tokensPerPoint` | `100000` | 接口未返回换算率时的兜底值 |

## 测试

```sh
node test/run.mjs
```

44 项检查，全部跑在本地 mock 上，不联网：IAM 流程（含错误密码、短信验证码、伪造登录表单、静默续期）、积分查询与兜底、插件各 hook 的返回结构、magpie 的包解析约定。真实 IAM 的首次登录仍建议手动确认一次。

## 限制

- 密码登录只在 `https://agi.tongji.edu.cn` 上启用；其它 `baseUrl` 只能用粘贴令牌。
- 自动续期碰到短信验证时不会自己发码，会把账户标记为需要重新登录。
- 平台若改了登录页结构（表单 action、`authnLcKey`、`spAuthChainCode`），登录会失败并报出原因，需要按新页面调整 `lib/iam.mjs`。
