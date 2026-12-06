window.__ModuleLoader__.load({
  id: 'dsh-tongji-points',
  factory(require) {
    const React = require('react')
    const { createPortal } = require('react-dom')
    const h = React.createElement
    const { useState, useEffect, useCallback, useRef } = React

    const API = '/plugins/tongji-points/api'
    const NS = 'tongji-points'
    const POLL_MS = 5 * 60 * 1000

    const zh = {
      chip: '同济积分',
      of: ' / ',
      loading: '查询中',
      unconfigured: '未连接',
      unauthorized: '令牌失效',
      failed: '查询失败',
      noPlan: '无有效套餐',
      title: '同济 AI 积分',
      subtitle: 'agi.tongji.edu.cn · 每周一 18:00（北京时间）重置',
      remaining: '剩余积分',
      used: '本周期已用',
      quota: '每周额度',
      resetAt: '下次重置',
      updatedAt: '更新于',
      plan: '套餐',
      refresh: '立即刷新',
      refreshing: '刷新中…',
      updateToken: '更新令牌',
      updateAccount: '更新账号',
      setupTitle: '连接同济 AI 平台',
      setupIntro: '使用统一身份认证账号自动续期，或手动粘贴浏览器登录令牌。凭据只保存在本机 DSH 凭据库，不会显示在界面上。',
      step1: '在浏览器打开 agi.tongji.edu.cn 并完成登录。',
      step2: '按 F12 打开开发者工具，切换到 Console。',
      step3: '运行下面的命令，令牌会复制到剪贴板：',
      step4: '把令牌粘贴到下方输入框并保存。',
      openSite: '打开平台',
      tokenLabel: '登录令牌',
      tokenPlaceholder: '粘贴 access_token',
      save: '保存并查询',
      saving: '保存中…',
      clear: '清除令牌',
      close: '关闭',
      copy: '复制命令',
      copied: '已复制',
      saveFailed: '保存失败',
      tokenHint: '令牌通常保存在浏览器的 sessionStorage 中，名称是 access_token。',
      errUnconfigured: '尚未配置登录令牌，点击这里连接同济 AI 平台。',
      errUnauthorized: '登录已失效，请使用统一身份认证重新登录，或切换手动令牌重新粘贴。',
      errNetwork: '无法连接 agi.tongji.edu.cn，请检查校园网或 VPN。',
      errNoPlan: '没有找到有效的积分套餐。',
      errOther: '查询失败',
      week: '每周',
      month: '每月',
      accountTab: '统一身份认证',
      tokenTab: '手动令牌',
      usernameLabel: '统一身份认证账号',
      usernamePlaceholder: '学号 / 工号',
      passwordLabel: '密码',
      passwordPlaceholder: '统一身份认证密码',
      loginAccount: '登录并查询',
      saveAccount: '保存并登录',
      loggingIn: '登录中…',
      logoutAccount: '退出账号',
      relogin: '重新登录',
      currentAccount: '当前账号',
      accountHint: '账号密码只保存在本机 DSH 凭据库，用于在令牌过期时自动重新登录。',
      accountWarning: '密码会以明文写入本机凭据文件，请只在个人设备上使用。',
      autoRefreshHint: '令牌过期会自动续期；如触发短信验证，会在这里提示输入验证码。',
      tokenSwitchHint: '保存手动令牌会关闭账号自动续期。',
      accountRequired: '请输入统一身份认证账号',
      passwordRequired: '请输入密码',
      loginFailed: '登录失败',
      smsRequired: '需要验证码',
      smsExpired: '验证码过期',
      smsTitle: '短信验证',
      smsIntro: '同济统一身份认证要求二次验证。请输入发送到手机的验证码。',
      smsCodeLabel: '短信验证码',
      smsCodePlaceholder: '6 位数字',
      smsSubmit: '提交验证码',
      smsResend: '重新发送',
      smsSentTo: '验证码已发送至',
      smsSentGeneric: '验证码已发送到你的手机或邮箱。',
      smsExpires: '剩余有效时间',
      smsExpiredHint: '验证码已过期，请重新登录。',
      smsCodeInvalid: '请输入 1–6 位数字验证码',
      smsCodeFailed: '验证码校验失败',
      smsResent: '验证码已重新发送',
      smsSent: '验证码已发送',
      errSmsRequired: '需要短信验证码才能继续。',
      errSmsExpired: '短信验证已过期，请重新登录。',
      errLoginFailed: '统一身份认证登录失败。',
      errSmsInvalid: '短信验证码不正确或已过期。',
      authMode: '登录方式',
      authModeAccount: '统一身份认证',
      authModeToken: '手动令牌',
      tokenExpires: '令牌有效期至',
      retryIn: '秒后可重试',
    }

    const en = {
      chip: 'Tongji points',
      of: ' / ',
      loading: 'Checking',
      unconfigured: 'Not connected',
      unauthorized: 'Token expired',
      failed: 'Query failed',
      noPlan: 'No plan',
      title: 'Tongji AI points',
      subtitle: 'agi.tongji.edu.cn · resets every Monday 18:00 (Beijing time)',
      remaining: 'Points left',
      used: 'Used this period',
      quota: 'Weekly quota',
      resetAt: 'Next reset',
      updatedAt: 'Updated',
      plan: 'Plan',
      refresh: 'Refresh now',
      refreshing: 'Refreshing…',
      updateToken: 'Update token',
      updateAccount: 'Update account',
      setupTitle: 'Connect Tongji AI platform',
      setupIntro: 'Sign in with your Tongji account for automatic renewal, or paste a browser session token. Credentials stay in the local DSH credential store and are never shown in the UI.',
      step1: 'Open agi.tongji.edu.cn in a browser and sign in.',
      step2: 'Press F12, then open the Console tab.',
      step3: 'Run the command below to copy the token:',
      step4: 'Paste the token into the field below and save.',
      openSite: 'Open platform',
      tokenLabel: 'Session token',
      tokenPlaceholder: 'Paste access_token',
      save: 'Save and query',
      saving: 'Saving…',
      clear: 'Clear token',
      close: 'Close',
      copy: 'Copy command',
      copied: 'Copied',
      saveFailed: 'Could not save',
      tokenHint: 'The token is usually kept in the browser sessionStorage under access_token.',
      errUnconfigured: 'No session token yet. Click to connect the Tongji AI platform.',
      errUnauthorized: 'Sign-in expired. Sign in with Tongji SSO, or switch to a manual token.',
      errNetwork: 'Cannot reach agi.tongji.edu.cn. Check the campus network or VPN.',
      errNoPlan: 'No active points plan was found.',
      errOther: 'Query failed',
      week: 'Weekly',
      month: 'Monthly',
      accountTab: 'Tongji SSO',
      tokenTab: 'Manual token',
      usernameLabel: 'Tongji account',
      usernamePlaceholder: 'Student or staff ID',
      passwordLabel: 'Password',
      passwordPlaceholder: 'Tongji password',
      loginAccount: 'Sign in and check',
      saveAccount: 'Save and sign in',
      loggingIn: 'Signing in…',
      logoutAccount: 'Sign out',
      relogin: 'Sign in again',
      currentAccount: 'Account',
      accountHint: 'The account and password are stored only in the local DSH credential store and are used to renew the token automatically.',
      accountWarning: 'The password is written to the local credential file in plain text; use this only on a personal device.',
      autoRefreshHint: 'Expired tokens renew automatically; if IAM asks for an SMS code, it will be requested here.',
      tokenSwitchHint: 'Saving a manual token turns off automatic account renewal.',
      accountRequired: 'Enter your Tongji account',
      passwordRequired: 'Enter your password',
      loginFailed: 'Sign-in failed',
      smsRequired: 'Code required',
      smsExpired: 'Code expired',
      smsTitle: 'SMS verification',
      smsIntro: 'Tongji IAM requires a second factor. Enter the code sent to your phone.',
      smsCodeLabel: 'SMS code',
      smsCodePlaceholder: '6 digits',
      smsSubmit: 'Submit code',
      smsResend: 'Resend',
      smsSentTo: 'Code sent to',
      smsSentGeneric: 'A code was sent to your phone or mailbox.',
      smsExpires: 'Expires in',
      smsExpiredHint: 'The code expired. Sign in again.',
      smsCodeInvalid: 'Enter a 1–6 digit code',
      smsCodeFailed: 'Code verification failed',
      smsResent: 'Code resent',
      smsSent: 'Code sent',
      errSmsRequired: 'An SMS code is required to continue.',
      errSmsExpired: 'SMS verification expired. Sign in again.',
      errLoginFailed: 'Tongji SSO sign-in failed.',
      errSmsInvalid: 'The SMS code is incorrect or expired.',
      authMode: 'Sign-in',
      authModeAccount: 'Tongji SSO',
      authModeToken: 'Manual token',
      tokenExpires: 'Token expires',
      retryIn: 's until retry',
    }

    const TOKEN_COMMAND = "copy(sessionStorage.getItem('access_token'))"

    function formatNumber(value) {
      const n = Number(value)
      if (!Number.isFinite(n)) return '—'
      return Math.abs(n - Math.round(n)) < 0.05
        ? Math.round(n).toLocaleString()
        : n.toFixed(1)
    }

    function formatReset(iso, locale) {
      if (!iso) return '—'
      const at = new Date(iso)
      if (Number.isNaN(at.getTime())) return '—'
      try {
        return new Intl.DateTimeFormat(locale === 'en' ? 'en-GB' : 'zh-CN', {
          timeZone: 'Asia/Shanghai',
          month: '2-digit',
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
        }).format(at)
      } catch {
        return at.toLocaleString()
      }
    }

    function formatTime(ms, locale) {
      if (!ms) return '—'
      const at = new Date(ms)
      if (Number.isNaN(at.getTime())) return '—'
      try {
        return new Intl.DateTimeFormat(locale === 'en' ? 'en-GB' : 'zh-CN', {
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
        }).format(at)
      } catch {
        return at.toLocaleTimeString()
      }
    }

    const CSS = `
.tp-chip{display:inline-flex;align-items:center;gap:8px;height:28px;padding:0 10px;border:1px solid var(--dsw-alias-border-l1);border-radius:999px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:1;cursor:pointer;white-space:nowrap;pointer-events:auto;transition:border-color .15s ease,color .15s ease}
.tp-chip:hover{border-color:var(--dsw-alias-border-l2);color:var(--dsw-alias-label-primary)}
.tp-chip:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
.tp-chip[data-tone="warn"] .tp-value{color:var(--dsw-alias-state-warn-primary)}
.tp-chip[data-tone="over"] .tp-value{color:var(--dsw-alias-state-error-primary)}
.tp-chip[data-tone="muted"] .tp-value{color:var(--dsw-alias-label-secondary)}
.tp-dot{width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-state-success-primary);flex:0 0 auto}
.tp-chip[data-tone="warn"] .tp-dot{background:var(--dsw-alias-state-warn-primary)}
.tp-chip[data-tone="over"] .tp-dot{background:var(--dsw-alias-state-error-primary)}
.tp-chip[data-tone="muted"] .tp-dot{background:var(--dsw-alias-state-idle-primary)}
.tp-label{color:var(--dsw-alias-label-secondary)}
.tp-value{color:var(--dsw-alias-label-primary);font-weight:600;font-variant-numeric:tabular-nums}
.tp-of{color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums}
.tp-bar{position:relative;width:54px;height:4px;border-radius:999px;background:var(--dsw-alias-bg-layer-2);overflow:hidden;flex:0 0 auto}
.tp-bar>i{position:absolute;inset:0 auto 0 0;display:block;border-radius:999px;background:var(--dsw-alias-brand-primary)}
.tp-chip[data-tone="warn"] .tp-bar>i{background:var(--dsw-alias-state-warn-primary)}
.tp-chip[data-tone="over"] .tp-bar>i{background:var(--dsw-alias-state-error-primary)}
.tp-overlay{position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;padding:24px;background:rgba(0,0,0,.38)}
.tp-modal{width:min(440px,100%);max-height:min(640px,90vh);overflow:auto;border:1px solid var(--dsw-alias-border-l1);border-radius:14px;background:var(--dsw-alias-bg-overlay);color:var(--dsw-alias-label-primary);box-shadow:0 18px 48px rgba(0,0,0,.28)}
.tp-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:18px 20px 10px}
.tp-head h3{margin:0;font-size:15px;font-weight:600;line-height:1.4}
.tp-sub{margin:3px 0 0;font-size:12px;color:var(--dsw-alias-label-secondary);line-height:1.5}
.tp-x{flex:0 0 auto;width:26px;height:26px;border:0;border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary);font-size:18px;line-height:1;cursor:pointer}
.tp-x:hover{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}
.tp-body{padding:4px 20px 20px}
.tp-hero{display:flex;align-items:baseline;gap:8px;margin:6px 0 10px}
.tp-hero b{font-size:30px;font-weight:650;font-variant-numeric:tabular-nums;line-height:1.1}
.tp-hero span{font-size:13px;color:var(--dsw-alias-label-secondary)}
.tp-track{height:6px;border-radius:999px;background:var(--dsw-alias-bg-layer-2);overflow:hidden;margin-bottom:14px}
.tp-track>i{display:block;height:100%;border-radius:999px;background:var(--dsw-alias-brand-primary)}
.tp-track[data-tone="warn"]>i{background:var(--dsw-alias-state-warn-primary)}
.tp-track[data-tone="over"]>i{background:var(--dsw-alias-state-error-primary)}
.tp-rows{display:grid;gap:8px;margin:0 0 16px}
.tp-row{display:flex;align-items:center;justify-content:space-between;gap:12px;font-size:12.5px;line-height:1.5}
.tp-row dt{color:var(--dsw-alias-label-secondary);margin:0}
.tp-row dd{margin:0;color:var(--dsw-alias-label-primary);font-variant-numeric:tabular-nums;text-align:right}
.tp-actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:4px}
.tp-btn{height:30px;padding:0 12px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:12.5px;cursor:pointer}
.tp-btn:hover{border-color:var(--dsw-alias-border-l2)}
.tp-btn:disabled{opacity:.55;cursor:default}
.tp-btn[data-kind="primary"]{border-color:transparent;background:var(--dsw-alias-brand-primary);color:var(--dsw-alias-bg-base)}
.tp-btn[data-kind="danger"]{color:var(--dsw-alias-state-error-primary)}
.tp-link{display:inline-flex;align-items:center;height:30px;padding:0 2px;color:var(--dsw-alias-brand-primary);font-size:12.5px;text-decoration:none}
.tp-link:hover{text-decoration:underline}
.tp-note{margin:10px 0 0;font-size:12px;line-height:1.6;color:var(--dsw-alias-label-secondary)}
.tp-steps{margin:10px 0 14px;padding-left:18px;font-size:12.5px;line-height:1.7;color:var(--dsw-alias-label-secondary)}
.tp-steps code{display:block;margin:6px 0 2px;padding:8px 10px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:11.5px;word-break:break-all}
.tp-tabs{display:flex;gap:4px;margin:8px 0 4px;padding:3px;border:1px solid var(--dsw-alias-border-l1);border-radius:9px;background:var(--dsw-alias-bg-layer-1)}
.tp-tab{flex:1;height:28px;border:0;border-radius:7px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;cursor:pointer}
.tp-tab:hover{color:var(--dsw-alias-label-primary)}
.tp-tab[data-active="true"]{background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);box-shadow:0 1px 2px rgba(0,0,0,.08)}
.tp-note.tp-warn{color:var(--dsw-alias-state-warn-primary)}
.tp-field{display:grid;gap:6px;margin:12px 0 0}
.tp-field label{font-size:12px;color:var(--dsw-alias-label-secondary)}
.tp-input{width:100%;height:32px;padding:0 10px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:inherit;font-size:12.5px;box-sizing:border-box}
.tp-input:focus{outline:none;border-color:var(--dsw-alias-brand-primary)}
.tp-error{margin:10px 0 0;font-size:12px;line-height:1.5;color:var(--dsw-alias-state-error-primary);word-break:break-word}
.tp-ok{margin:10px 0 0;font-size:12px;line-height:1.5;color:var(--dsw-alias-state-success-primary)}
`

    function useLocale(ctx) {
      const [, force] = useState(0)
      useEffect(() => ctx.locale.subscribe(() => force(value => value + 1)), [ctx])
      return ctx.locale.getSnapshot().active
    }

    function toneOf(data) {
      if (!data || !data.ok) return 'muted'
      const included = Number(data.included) || 0
      const used = Number(data.used) || 0
      if (included <= 0) return 'normal'
      const ratio = used / included
      if (ratio >= 1) return 'over'
      if (ratio >= 0.8) return 'warn'
      return 'normal'
    }

    function chipText(data, t) {
      if (!data) return t('loading')
      if (data.ok) return null
      if (data.challenge) return t('smsRequired')
      switch (data.code) {
        case 'unconfigured': return t('unconfigured')
        case 'unauthorized': return t('unauthorized')
        case 'no-plan': return t('noPlan')
        case 'network': return t('failed')
        case 'sms-required': return t('smsRequired')
        case 'sms-expired': return t('smsExpired')
        case 'login-failed': return t('loginFailed')
        case 'no-challenge': return t('loginFailed')
        default: return t('failed')
      }
    }

    function describeError(data, t) {
      if (!data) return ''
      switch (data.code) {
        case 'unconfigured': return t('errUnconfigured')
        case 'unauthorized': return t('errUnauthorized')
        case 'network': return t('errNetwork')
        case 'no-plan': return t('errNoPlan')
        case 'sms-required': return t('errSmsRequired')
        case 'sms-expired': return t('errSmsExpired')
        case 'login-failed': return data.message || t('errLoginFailed')
        case 'sms-invalid': return data.message || t('errSmsInvalid')
        default: return data.message ? `${t('errOther')}: ${data.message}` : t('errOther')
      }
    }

    function Chip(props) {
      const { ctx } = props
      const locale = useLocale(ctx)
      const t = ctx.locale.bind(NS)
      const [state, setState] = useState({ phase: 'loading', data: undefined })
      const [open, setOpen] = useState(false)
      const [tab, setTab] = useState('account')
      const [editing, setEditing] = useState(false)
      const [username, setUsername] = useState('')
      const [password, setPassword] = useState('')
      const [token, setToken] = useState('')
      const [code, setCode] = useState('')
      const [saving, setSaving] = useState(false)
      const [refreshing, setRefreshing] = useState(false)
      const [formError, setFormError] = useState('')
      const [notice, setNotice] = useState('')
      const [copied, setCopied] = useState(false)
      const [now, setNow] = useState(Date.now())
      const inputRef = useRef(null)
      const usernameRef = useRef(null)
      const passwordRef = useRef(null)
      const codeRef = useRef(null)
      const alive = useRef(true)

      useEffect(() => () => { alive.current = false }, [])

      const load = useCallback(async (force) => {
        if (force) setRefreshing(true)
        try {
          const response = await fetch(`${API}${force ? '/refresh' : '/state'}`, {
            method: force ? 'POST' : 'GET',
            headers: { accept: 'application/json' },
          })
          const data = await response.json()
          if (!alive.current) return
          setState({ phase: 'ready', data })
        } catch (error) {
          if (!alive.current) return
          setState({ phase: 'ready', data: { ok: false, code: 'network', message: String(error?.message || error) } })
        } finally {
          if (alive.current && force) setRefreshing(false)
        }
      }, [])

      useEffect(() => {
        load(false)
        const id = setInterval(() => load(false), POLL_MS)
        return () => clearInterval(id)
      }, [load])

      useEffect(() => {
        if (!open) return
        const onKey = event => {
          if (event.key === 'Escape') setOpen(false)
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
      }, [open])

      useEffect(() => {
        if (!open) return
        const id = setInterval(() => setNow(Date.now()), 1000)
        return () => clearInterval(id)
      }, [open])

      useEffect(() => {
        if (!open) return
        const id = setTimeout(() => {
          if (codeRef.current) codeRef.current.focus()
          else if (tab === 'account' && usernameRef.current) usernameRef.current.focus()
          else inputRef.current?.focus()
        }, 30)
        return () => clearTimeout(id)
      }, [open, tab, editing, state.data?.code])

      const data = state.data
      const tone = toneOf(data)
      const configured = Boolean(data?.configured) || (data?.ok === true)
      const ratio = data?.ok && Number(data.included) > 0
        ? Math.max(0, Math.min(100, (Number(data.used) / Number(data.included)) * 100))
        : 0
      const authMode = data?.authMode || (data?.username ? 'account' : (configured ? 'token' : 'none'))
      const hasAccount = authMode === 'account' && Boolean(data?.username)
      const smsPending = Boolean(data?.challenge) || data?.code === 'sms-required' || data?.code === 'sms-expired'
      const challenge = data?.challenge
      const challengeExpiresAt = Number(challenge?.expiresAt) || 0
      const challengeLeft = challengeExpiresAt > now ? Math.max(0, Math.ceil((challengeExpiresAt - now) / 1000)) : 0
      const challengeGone = smsPending && (!challenge || challengeExpiresAt <= now)
      const retryAt = data?.retryAt ? Date.parse(data.retryAt) : 0
      const retryLeft = retryAt > now ? Math.max(0, Math.ceil((retryAt - now) / 1000)) : 0

      const request = useCallback(async (path, init) => {
        const response = await fetch(`${API}${path}`, init)
        const json = await response.json()
        if (!alive.current) return undefined
        setState({ phase: 'ready', data: json })
        return json
      }, [])

      const saveAccount = async () => {
        const name = username.trim()
        if (!name) { setFormError(t('accountRequired')); return }
        if (!password) { setFormError(t('passwordRequired')); return }
        setSaving(true); setFormError(''); setNotice('')
        try {
          const json = await request('/account', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ username: name, password }),
          })
          if (!json) return
          if (json.ok || json.code === 'sms-required') setPassword('')
          if (json.ok) { setEditing(false); setOpen(false); return }
          if (json.code === 'sms-required') { setNotice(t('smsSent')); return }
          setFormError(json.message || t('saveFailed'))
        } catch (error) {
          if (alive.current) setFormError(String(error?.message || error))
        } finally {
          if (alive.current) setSaving(false)
        }
      }

      const saveToken = async () => {
        const value = token.trim()
        if (value.length < 16) { setFormError(t('saveFailed')); return }
        setSaving(true); setFormError(''); setNotice('')
        try {
          const json = await request('/token', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ token: value }),
          })
          if (!json) return
          if (json.saved && json.ok) {
            setToken('')
            setEditing(false)
            setOpen(false)
            return
          }
          setFormError(json.message || t('saveFailed'))
        } catch (error) {
          if (alive.current) setFormError(String(error?.message || error))
        } finally {
          if (alive.current) setSaving(false)
        }
      }

      const submitCode = async () => {
        const value = code.trim()
        if (!/^\d{1,6}$/.test(value)) { setFormError(t('smsCodeInvalid')); return }
        setSaving(true); setFormError(''); setNotice('')
        try {
          const json = await request('/code', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ code: value }),
          })
          if (!json) return
          if (json.ok) {
            setCode('')
            setEditing(false)
            setOpen(false)
            return
          }
          setFormError(json.message || t('smsCodeFailed'))
        } catch (error) {
          if (alive.current) setFormError(String(error?.message || error))
        } finally {
          if (alive.current) setSaving(false)
        }
      }

      const resendCode = async () => {
        setSaving(true); setFormError(''); setNotice('')
        try {
          const json = await request('/code/resend', { method: 'POST' })
          if (!json) return
          if (json.code === 'sms-required') setNotice(json.message || t('smsResent'))
          else setFormError(json.message || t('smsCodeFailed'))
        } catch (error) {
          if (alive.current) setFormError(String(error?.message || error))
        } finally {
          if (alive.current) setSaving(false)
        }
      }

      const relogin = async () => {
        setSaving(true); setFormError(''); setNotice('')
        try {
          const json = await request('/login', { method: 'POST' })
          if (!json) return
          if (json.ok) { setEditing(false); setOpen(false); return }
          if (json.code === 'sms-required') { setNotice(t('smsSent')); return }
          setFormError(json.message || t('loginFailed'))
        } catch (error) {
          if (alive.current) setFormError(String(error?.message || error))
        } finally {
          if (alive.current) setSaving(false)
        }
      }

      const clearAccount = async () => {
        setSaving(true); setFormError(''); setNotice('')
        try {
          const json = await request('/account', { method: 'DELETE' })
          if (!json) return
          setUsername(''); setPassword(''); setCode(''); setToken('')
          if (json.ok) { setEditing(false); setOpen(false); return }
          setNotice(json.message || '')
        } catch (error) {
          if (alive.current) setFormError(String(error?.message || error))
        } finally {
          if (alive.current) setSaving(false)
        }
      }

      const clearToken = async () => {
        setSaving(true); setFormError(''); setNotice('')
        try {
          const json = await request('/token', { method: 'DELETE' })
          if (!json) return
          setToken('')
          if (json.ok) { setEditing(false); setOpen(false); return }
          setNotice(json.message || '')
        } catch (error) {
          if (alive.current) setFormError(String(error?.message || error))
        } finally {
          if (alive.current) setSaving(false)
        }
      }

      const copyCommand = async () => {
        try {
          await navigator.clipboard.writeText(TOKEN_COMMAND)
          setCopied(true)
          setTimeout(() => { if (alive.current) setCopied(false) }, 1600)
        } catch {
          setCopied(false)
        }
      }

      const openModal = () => {
        setFormError('')
        setNotice('')
        setEditing(false)
        setCode('')
        setNow(Date.now())
        setTab(data?.authMode === 'token' && data?.code !== 'unauthorized' ? 'token' : 'account')
        setUsername(data?.username || '')
        setOpen(true)
        // Always re-check when the panel opens. A stale "not connected" chip
        // must not hide a token that was saved after the last poll.
        load(true)
      }

      const updateCredential = () => {
        setFormError('')
        setNotice('')
        setToken('')
        setPassword('')
        setTab(authMode === 'token' ? 'token' : 'account')
        setEditing(true)
      }

      const openSiteLink = h('a', {
        className: 'tp-link',
        href: 'https://agi.tongji.edu.cn/system/my-subscriptions',
        target: '_blank',
        rel: 'noreferrer noopener',
      }, t('openSite'))

      const accountForm = h(React.Fragment, null,
        h('div', { className: 'tp-field' },
          h('label', { htmlFor: 'tp-username' }, t('usernameLabel')),
          h('input', {
            id: 'tp-username',
            ref: usernameRef,
            className: 'tp-input',
            type: 'text',
            autoComplete: 'username',
            spellCheck: false,
            placeholder: t('usernamePlaceholder'),
            value: username,
            onChange: event => setUsername(event.target.value),
            onKeyDown: event => { if (event.key === 'Enter' && !saving) saveAccount() },
          }),
        ),
        h('div', { className: 'tp-field' },
          h('label', { htmlFor: 'tp-password' }, t('passwordLabel')),
          h('input', {
            id: 'tp-password',
            ref: passwordRef,
            className: 'tp-input',
            type: 'password',
            autoComplete: 'off',
            placeholder: t('passwordPlaceholder'),
            value: password,
            onChange: event => setPassword(event.target.value),
            onKeyDown: event => { if (event.key === 'Enter' && !saving) saveAccount() },
          }),
        ),
        h('p', { className: 'tp-note' }, t('accountHint')),
        h('p', { className: 'tp-note tp-warn' }, t('accountWarning')),
        h('div', { className: 'tp-actions' },
          h('button', {
            type: 'button',
            className: 'tp-btn',
            'data-kind': 'primary',
            disabled: saving,
            onClick: saveAccount,
          }, saving ? t('loggingIn') : (hasAccount ? t('saveAccount') : t('loginAccount'))),
          hasAccount ? h('button', {
            type: 'button',
            className: 'tp-btn',
            disabled: saving || retryLeft > 0,
            onClick: relogin,
          }, retryLeft > 0 ? `${t('relogin')} (${retryLeft}${t('retryIn')})` : t('relogin')) : null,
          hasAccount ? h('button', {
            type: 'button',
            className: 'tp-btn',
            'data-kind': 'danger',
            disabled: saving,
            onClick: clearAccount,
          }, t('logoutAccount')) : null,
        ),
      )

      const tokenForm = h(React.Fragment, null,
        h('ol', { className: 'tp-steps' },
          h('li', null, t('step1')),
          h('li', null, t('step2')),
          h('li', null,
            t('step3'),
            h('code', null, TOKEN_COMMAND),
            h('button', { type: 'button', className: 'tp-btn', onClick: copyCommand }, copied ? t('copied') : t('copy')),
          ),
          h('li', null, t('step4')),
        ),
        h('div', { className: 'tp-field' },
          h('label', { htmlFor: 'tp-token' }, t('tokenLabel')),
          h('input', {
            id: 'tp-token',
            ref: inputRef,
            className: 'tp-input',
            type: 'password',
            autoComplete: 'off',
            spellCheck: false,
            placeholder: t('tokenPlaceholder'),
            value: token,
            onChange: event => setToken(event.target.value),
            onKeyDown: event => { if (event.key === 'Enter' && !saving) saveToken() },
          }),
          h('p', { className: 'tp-note' }, t('tokenHint')),
          h('p', { className: 'tp-note' }, t('tokenSwitchHint')),
        ),
        h('div', { className: 'tp-actions' },
          h('button', {
            type: 'button',
            className: 'tp-btn',
            'data-kind': 'primary',
            disabled: saving || token.trim().length < 16,
            onClick: saveToken,
          }, saving ? t('saving') : t('save')),
          configured ? h('button', {
            type: 'button',
            className: 'tp-btn',
            'data-kind': 'danger',
            disabled: saving,
            onClick: clearToken,
          }, t('clear')) : null,
        ),
      )

      const smsForm = h(React.Fragment, null,
        h('p', { className: 'tp-note' },
          challenge?.mobile ? `${t('smsSentTo')} ${challenge.mobile}` : (challenge?.email ? `${t('smsSentTo')} ${challenge.email}` : t('smsSentGeneric')),
        ),
        challengeGone
          ? h('p', { className: 'tp-error' }, t('smsExpiredHint'))
          : h('p', { className: 'tp-note' }, `${t('smsExpires')} ${challengeLeft}s`),
        h('div', { className: 'tp-field' },
          h('label', { htmlFor: 'tp-code' }, t('smsCodeLabel')),
          h('input', {
            id: 'tp-code',
            ref: codeRef,
            className: 'tp-input',
            type: 'text',
            inputMode: 'numeric',
            autoComplete: 'one-time-code',
            maxLength: 6,
            placeholder: t('smsCodePlaceholder'),
            value: code,
            onChange: event => setCode(event.target.value.replace(/\D/g, '').slice(0, 6)),
            onKeyDown: event => { if (event.key === 'Enter' && !saving) submitCode() },
          }),
        ),
        h('div', { className: 'tp-actions' },
          h('button', {
            type: 'button',
            className: 'tp-btn',
            'data-kind': 'primary',
            disabled: saving || challengeGone || code.trim().length === 0,
            onClick: submitCode,
          }, saving ? t('saving') : t('smsSubmit')),
          h('button', {
            type: 'button',
            className: 'tp-btn',
            disabled: saving || challengeGone || (challenge?.sentAt && now - challenge.sentAt < 60_000),
            onClick: resendCode,
          }, t('smsResend')),
          h('button', {
            type: 'button',
            className: 'tp-btn',
            disabled: saving,
            onClick: relogin,
          }, t('relogin')),
        ),
        hasAccount ? h('p', { className: 'tp-note' }, `${t('currentAccount')}: ${data.username}`) : null,
        hasAccount ? h('div', { className: 'tp-actions' },
          h('button', {
            type: 'button',
            className: 'tp-btn',
            disabled: saving,
            onClick: updateCredential,
          }, t('updateAccount')),
          h('button', {
            type: 'button',
            className: 'tp-btn',
            'data-kind': 'danger',
            disabled: saving,
            onClick: clearAccount,
          }, t('logoutAccount')),
        ) : null,
        h('div', { className: 'tp-actions' }, openSiteLink),
      )

      const chipLabel = data?.ok
        ? h(React.Fragment, null,
          h('span', { className: 'tp-label' }, t('chip')),
          h('span', { className: 'tp-value' }, formatNumber(data.remaining)),
          h('span', { className: 'tp-of' }, t('of') + formatNumber(data.included)),
        )
        : h('span', { className: 'tp-label' }, `${t('chip')} · ${chipText(data, t)}`)

      const tooltip = data?.ok
        ? `${data.planName || t('plan')} · ${t('used')} ${formatNumber(data.used)} / ${formatNumber(data.included)} · ${t('resetAt')} ${formatReset(data.resetAt, locale)}`
        : describeError(data, t)

      const modalTitle = data?.ok ? t('title') : (smsPending && !editing ? t('smsTitle') : t('setupTitle'))
      const modalSubtitle = data?.ok ? t('subtitle') : (smsPending && !editing ? t('smsIntro') : t('setupIntro'))

      const modal = !open ? null : h('div', {
        className: 'tp-overlay',
        onMouseDown: event => { if (event.target === event.currentTarget) setOpen(false) },
      },
      h('div', {
        className: 'tp-modal',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-labelledby': 'tp-title',
      },
      h('div', { className: 'tp-head' },
        h('div', null,
          h('h3', { id: 'tp-title' }, modalTitle),
          h('p', { className: 'tp-sub' }, modalSubtitle),
        ),
        h('button', { type: 'button', className: 'tp-x', 'aria-label': t('close'), onClick: () => setOpen(false) }, '×'),
      ),
      h('div', { className: 'tp-body' },
        data?.ok
          ? h(React.Fragment, null,
            h('div', { className: 'tp-hero' },
              h('b', null, formatNumber(data.remaining)),
              h('span', null, `${t('remaining')} · ${formatNumber(data.included)}`),
            ),
            h('div', { className: 'tp-track', 'data-tone': tone }, h('i', { style: { width: `${ratio}%` } })),
            h('dl', { className: 'tp-rows' },
              h('div', { className: 'tp-row' }, h('dt', null, t('plan')), h('dd', null, data.planName || '—')),
              h('div', { className: 'tp-row' }, h('dt', null, t('used')), h('dd', null, `${formatNumber(data.used)} / ${formatNumber(data.included)}`)),
              h('div', { className: 'tp-row' }, h('dt', null, t('resetAt')), h('dd', null, `${data.cycle === 'week' ? t('week') : t('month')} · ${formatReset(data.resetAt, locale)}`)),
              h('div', { className: 'tp-row' }, h('dt', null, t('updatedAt')), h('dd', null, formatTime(data.fetchedAt, locale))),
              data.tokenExpiresAt
                ? h('div', { className: 'tp-row' }, h('dt', null, t('tokenExpires')), h('dd', null, formatReset(data.tokenExpiresAt, locale)))
                : null,
              h('div', { className: 'tp-row' },
                h('dt', null, t('authMode')),
                h('dd', null, hasAccount ? `${t('authModeAccount')} · ${data.username}` : t('authModeToken')),
              ),
            ),
            h('div', { className: 'tp-actions' },
              h('button', {
                type: 'button',
                className: 'tp-btn',
                'data-kind': 'primary',
                disabled: refreshing || saving,
                onClick: () => load(true),
              }, refreshing ? t('refreshing') : t('refresh')),
              h('button', {
                type: 'button',
                className: 'tp-btn',
                disabled: saving,
                onClick: updateCredential,
              }, hasAccount ? t('updateAccount') : t('updateToken')),
              hasAccount ? h('button', {
                type: 'button',
                className: 'tp-btn',
                'data-kind': 'danger',
                disabled: saving,
                onClick: clearAccount,
              }, t('logoutAccount')) : null,
              openSiteLink,
            ),
            hasAccount ? h('p', { className: 'tp-note' }, t('autoRefreshHint')) : null,
            editing
              ? h(React.Fragment, null,
                h('div', { className: 'tp-tabs' },
                  h('button', {
                    type: 'button',
                    className: 'tp-tab',
                    'data-active': tab === 'account' ? 'true' : 'false',
                    onClick: () => { setTab('account'); setFormError('') },
                  }, t('accountTab')),
                  h('button', {
                    type: 'button',
                    className: 'tp-tab',
                    'data-active': tab === 'token' ? 'true' : 'false',
                    onClick: () => { setTab('token'); setFormError('') },
                  }, t('tokenTab')),
                ),
                tab === 'account' ? accountForm : tokenForm,
                formError ? h('p', { className: 'tp-error' }, formError) : null,
                notice ? h('p', { className: 'tp-ok' }, notice) : null,
              )
              : null,
            !editing && formError ? h('p', { className: 'tp-error' }, formError) : null,
            !editing && notice ? h('p', { className: 'tp-ok' }, notice) : null,
          )
          : h(React.Fragment, null,
            smsPending && !editing
              ? smsForm
              : h(React.Fragment, null,
                h('div', { className: 'tp-tabs' },
                  h('button', {
                    type: 'button',
                    className: 'tp-tab',
                    'data-active': tab === 'account' ? 'true' : 'false',
                    onClick: () => { setTab('account'); setFormError('') },
                  }, t('accountTab')),
                  h('button', {
                    type: 'button',
                    className: 'tp-tab',
                    'data-active': tab === 'token' ? 'true' : 'false',
                    onClick: () => { setTab('token'); setFormError('') },
                  }, t('tokenTab')),
                ),
                tab === 'account' ? accountForm : tokenForm,
                h('div', { className: 'tp-actions' }, openSiteLink),
              ),
            data && !smsPending ? h('p', { className: 'tp-error' }, describeError(data, t)) : null,
            formError ? h('p', { className: 'tp-error' }, formError) : null,
            notice ? h('p', { className: 'tp-ok' }, notice) : null,
          ),
      ),
      ),
      )

      return h(React.Fragment, null,
        h('style', null, CSS),
        h('button', {
          type: 'button',
          className: 'tp-chip',
          'data-tone': tone,
          title: tooltip,
          'aria-label': tooltip,
          onClick: openModal,
        },
        h('span', { className: 'tp-dot', 'aria-hidden': true }),
        chipLabel,
        data?.ok ? h('span', { className: 'tp-bar', 'aria-hidden': true }, h('i', { style: { width: `${ratio}%` } })) : null,
        ),
        modal === null ? null : createPortal(modal, document.body),
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => {
          const disposeZh = ctx.locale.register(NS, 'zh', zh)
          const disposeEn = ctx.locale.register(NS, 'en', en)
          return () => {
            disposeZh()
            disposeEn()
          }
        })
        ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock',
          id: 'tongji-points',
          order: 6,
        }, props => h(Chip, { ...props, ctx })))
      },
    }
  },
})
