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
      setupTitle: '连接同济 AI 平台',
      setupIntro: '平台控制台需要浏览器登录令牌。令牌只保存在本机 DSH 凭据库，不会显示在界面上。',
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
      errUnauthorized: '登录令牌已失效，请重新获取并更新。',
      errNetwork: '无法连接 agi.tongji.edu.cn，请检查校园网或 VPN。',
      errNoPlan: '没有找到有效的积分套餐。',
      errOther: '查询失败',
      week: '每周',
      month: '每月',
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
      setupTitle: 'Connect Tongji AI platform',
      setupIntro: 'The console API requires your browser session token. It is stored only in the local DSH credential store and is never shown in the UI.',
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
      errUnauthorized: 'The session token expired. Fetch a new one and update it here.',
      errNetwork: 'Cannot reach agi.tongji.edu.cn. Check the campus network or VPN.',
      errNoPlan: 'No active points plan was found.',
      errOther: 'Query failed',
      week: 'Weekly',
      month: 'Monthly',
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
      switch (data.code) {
        case 'unconfigured': return t('unconfigured')
        case 'unauthorized': return t('unauthorized')
        case 'no-plan': return t('noPlan')
        case 'network': return t('failed')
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
        default: return data.message ? `${t('errOther')}: ${data.message}` : t('errOther')
      }
    }

    function Chip(props) {
      const { ctx } = props
      const locale = useLocale(ctx)
      const t = ctx.locale.bind(NS)
      const [state, setState] = useState({ phase: 'loading', data: undefined })
      const [open, setOpen] = useState(false)
      const [editing, setEditing] = useState(false)
      const [token, setToken] = useState('')
      const [saving, setSaving] = useState(false)
      const [refreshing, setRefreshing] = useState(false)
      const [formError, setFormError] = useState('')
      const [copied, setCopied] = useState(false)
      const inputRef = useRef(null)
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
        if (open && state.data && !state.data.ok) {
          const id = setTimeout(() => inputRef.current?.focus(), 30)
          return () => clearTimeout(id)
        }
      }, [open, state.data])

      const data = state.data
      const tone = toneOf(data)
      const configured = Boolean(data?.configured) || (data?.ok === true)
      const ratio = data?.ok && Number(data.included) > 0
        ? Math.max(0, Math.min(100, (Number(data.used) / Number(data.included)) * 100))
        : 0

      const save = async () => {
        const value = token.trim()
        if (value.length < 16) {
          setFormError(t('saveFailed'))
          return
        }
        setSaving(true)
        setFormError('')
        try {
          const response = await fetch(`${API}/token`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ token: value }),
          })
          const json = await response.json()
          if (!alive.current) return
          if (json?.saved) {
            setState({ phase: 'ready', data: json })
            if (json.ok) {
              setToken('')
              setEditing(false)
              setOpen(false)
            } else {
              setFormError(json.message || t('saveFailed'))
            }
          } else {
            setFormError(json?.message || t('saveFailed'))
          }
        } catch (error) {
          if (alive.current) setFormError(String(error?.message || error))
        } finally {
          if (alive.current) setSaving(false)
        }
      }

      const clear = async () => {
        setSaving(true)
        setFormError('')
        try {
          const response = await fetch(`${API}/token`, { method: 'DELETE' })
          const json = await response.json()
          if (!alive.current) return
          setState({ phase: 'ready', data: json })
          setToken('')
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
        setEditing(false)
        setOpen(true)
        if (configured) load(true)
      }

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
          h('h3', { id: 'tp-title' }, data?.ok ? t('title') : t('setupTitle')),
          h('p', { className: 'tp-sub' }, data?.ok ? t('subtitle') : t('setupIntro')),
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
                onClick: () => { setFormError(''); setToken(''); setEditing(true) },
              }, t('updateToken')),
              h('a', {
                className: 'tp-link',
                href: 'https://agi.tongji.edu.cn/system/my-subscriptions',
                target: '_blank',
                rel: 'noreferrer noopener',
              }, t('openSite')),
            ),
            token !== '' || formError || editing
              ? h(React.Fragment, null,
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
                    onKeyDown: event => { if (event.key === 'Enter' && !saving) save() },
                  }),
                ),
                h('div', { className: 'tp-actions' },
                  h('button', { type: 'button', className: 'tp-btn', 'data-kind': 'primary', disabled: saving, onClick: save }, saving ? t('saving') : t('save')),
                  h('button', { type: 'button', className: 'tp-btn', 'data-kind': 'danger', disabled: saving, onClick: clear }, t('clear')),
                ),
                formError ? h('p', { className: 'tp-error' }, formError) : null,
              )
              : null,
          )
          : h(React.Fragment, null,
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
                onKeyDown: event => { if (event.key === 'Enter' && !saving) save() },
              }),
              h('p', { className: 'tp-note' }, t('tokenHint')),
            ),
            h('div', { className: 'tp-actions' },
              h('button', { type: 'button', className: 'tp-btn', 'data-kind': 'primary', disabled: saving || token.trim().length < 16, onClick: save }, saving ? t('saving') : t('save')),
              configured ? h('button', { type: 'button', className: 'tp-btn', 'data-kind': 'danger', disabled: saving, onClick: clear }, t('clear')) : null,
              h('a', {
                className: 'tp-link',
                href: 'https://agi.tongji.edu.cn/system/my-subscriptions',
                target: '_blank',
                rel: 'noreferrer noopener',
              }, t('openSite')),
            ),
            data ? h('p', { className: 'tp-error' }, describeError(data, t)) : null,
            formError ? h('p', { className: 'tp-error' }, formError) : null,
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
