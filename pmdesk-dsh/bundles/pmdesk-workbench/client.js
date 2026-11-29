/**
 * pmdesk workbench client half.
 *
 * The workbench is a DSH-native surface, not a standalone site:
 *   conversation.view[pmdesk]  requirement workbench inside its own session
 *   main[pmdesk]               sidebar navigator (list + intake + open session)
 *   sidebar.panellist          sidebar entry
 *   tool.call.toolview[pmdesk_propose_action]  proposal card in the chat
 */
window.__ModuleLoader__.load({
  id: '@local/pmdesk-workbench',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useCallback, useRef } = React

    const API = '/pmdesk/api'
    const PANEL_ID = 'pmdesk'

    /** Set by apply(ctx); used to open the requirement conversation. */
    let host = null
    let announce = () => {}
    /** Acting role; the host has a single local user, so the workbench lets the
     * reviewer switch hats explicitly instead of faking multi-user sessions. */
    let actRole = 'pm'
    function setActRole(next) {
      actRole = next
    }

    /**
     * Right-Sidebar controller (client service `sidebarRight`, provided by
     * `@deepseek-ai/dsh-client-ui-sidebar-right`). Resolved once in apply();
     * `openResource` is what turns a file address into a preview tab.
     */
    let sidebarRight = null
    function resolveSidebarRight(ctx) {
      if (sidebarRight) return sidebarRight
      try {
        sidebarRight = ctx.sidebarRight || ctx.get('sidebarRight') || null
      } catch (error) {
        sidebarRight = null
      }
      return sidebarRight
    }

    /**
     * Build `dsh-resource://file/session/<sessionId>/<path>` exactly as the Host
     * parses it (`dsh-util-workspace-path`): every segment component-encoded, `:`
     * kept literal for drive letters, backslashes normalized.
     */
    function sessionFileAddress(sessionId, relPath) {
      const encode = (segment) => encodeURIComponent(segment).replace(/%3A/gi, ':')
      const normalized = String(relPath == null ? '' : relPath).replace(/\\/g, '/').replace(/^(?:\.\/)+/, '')
      const path = normalized.split('/').map(encode).join('/')
      return 'dsh-resource://file/session/' + encode(String(sessionId || '')) + '/' + path
    }

    /**
     * Open one artifact file in the DSH right Sidebar. Returns false when the
     * service is unavailable or no tab type claims the address, so callers can
     * fall back to the inline preview instead of failing the click.
     */
    function openInSidebar(sessionId, relPath) {
      if (!sidebarRight || !sessionId || !relPath) return false
      try {
        sidebarRight.openResource(sessionFileAddress(sessionId, relPath))
        return true
      } catch (error) {
        return false
      }
    }

    /* ---- split pane ------------------------------------------------------ */

    const SPLIT_DEFAULT = 380
    const SPLIT_MIN = 280
    const SPLIT_MAX = 640
    const SPLIT_KEY = 'pmdesk.splitWidth'

    function clampSplit(value) {
      const num = Number(value)
      if (!Number.isFinite(num)) return SPLIT_DEFAULT
      return Math.max(SPLIT_MIN, Math.min(SPLIT_MAX, Math.round(num)))
    }

    function loadSplit() {
      try {
        const raw = window.localStorage.getItem(SPLIT_KEY)
        return raw ? clampSplit(raw) : SPLIT_DEFAULT
      } catch (error) {
        return SPLIT_DEFAULT
      }
    }

    function storeSplit(value) {
      try {
        window.localStorage.setItem(SPLIT_KEY, String(clampSplit(value)))
      } catch (error) {
        /* private mode: keep the in-memory value only */
      }
    }

    /* ---- tiny markdown renderer (no third-party dependency) -------------- */

    function escapeHtml(value) {
      return String(value == null ? '' : value)
        .split('&').join('&amp;')
        .split('<').join('&lt;')
        .split('>').join('&gt;')
        .split('"').join('&quot;')
        .split("'").join('&#39;')
    }

    function inlineMarkdown(text) {
      return escapeHtml(text)
        .split('`').map((part, index) => (index % 2 === 1 ? '<code>' + part + '</code>' : part)).join('')
        .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    }

    /** Headings, lists, quotes, fenced code, inline code and bold. Enough for PRD 文档。 */
    function markdownToHtml(source) {
      const lines = String(source == null ? '' : source).replace(/\r\n/g, '\n').split('\n')
      const out = []
      let inCode = false
      let listTag = ''
      const closeList = () => {
        if (listTag) {
          out.push('</' + listTag + '>')
          listTag = ''
        }
      }
      for (const raw of lines) {
        if (/^```/.test(raw)) {
          closeList()
          if (inCode) {
            out.push('</code></pre>')
            inCode = false
          } else {
            out.push('<pre><code>')
            inCode = true
          }
          continue
        }
        if (inCode) {
          out.push(escapeHtml(raw))
          continue
        }
        if (!raw.trim()) {
          closeList()
          continue
        }
        const heading = /^(#{1,6})\s+(.*)$/.exec(raw)
        if (heading) {
          closeList()
          const level = heading[1].length
          out.push('<h' + level + '>' + inlineMarkdown(heading[2]) + '</h' + level + '>')
          continue
        }
        if (/^>\s?/.test(raw)) {
          closeList()
          out.push('<blockquote>' + inlineMarkdown(raw.replace(/^>\s?/, '')) + '</blockquote>')
          continue
        }
        const bullet = /^\s*[-*+]\s+(.*)$/.exec(raw)
        if (bullet) {
          if (listTag !== 'ul') {
            closeList()
            out.push('<ul>')
            listTag = 'ul'
          }
          out.push('<li>' + inlineMarkdown(bullet[1]) + '</li>')
          continue
        }
        const ordered = /^\s*\d+[.)]\s+(.*)$/.exec(raw)
        if (ordered) {
          if (listTag !== 'ol') {
            closeList()
            out.push('<ol>')
            listTag = 'ol'
          }
          out.push('<li>' + inlineMarkdown(ordered[1]) + '</li>')
          continue
        }
        closeList()
        out.push('<p>' + inlineMarkdown(raw) + '</p>')
      }
      if (inCode) out.push('</code></pre>')
      closeList()
      return out.join('\n')
    }

    const DOC_STYLE = {
      fontSize: 13,
      lineHeight: 1.75,
      color: 'inherit',
    }

    function renderDocument(content) {
      const html = markdownToHtml(content)
      return h('div', {
        style: DOC_STYLE,
        dangerouslySetInnerHTML: { __html: html },
      })
    }

    /**
     * Two palettes lifted from the reference screenshots: warm near-white
     * canvas with near-black ink, and its dark counterpart. The active one
     * follows the theme the user picks in DSH (`theme` service), not the OS.
     */
    const PALETTES = {
      light: {
        bg: '#fafaf9',
        layer1: '#ffffff',
        layer2: '#f2f2f0',
        border: '#ececea',
        border2: '#dededb',
        brand: '#3b6ef6',
        text: '#1d1d1f',
        sub: '#8a8a8f',
        err: '#d64545',
        ok: '#22a06b',
        warn: '#d98324',
        idle: '#9a9aa0',
        violet: '#7a5af8',
        onPrimary: '#ffffff',
        dot: 'rgba(29,29,31,0.045)',
        shadow: '0 1px 2px rgba(29,29,31,0.05)',
      },
      dark: {
        bg: '#161617',
        layer1: '#1e1e20',
        layer2: '#26262a',
        border: '#2b2b2f',
        border2: '#3a3a40',
        brand: '#7d9dff',
        text: '#f2f2f4',
        sub: '#9a9aa2',
        err: '#ff7a7a',
        ok: '#3ecf8e',
        warn: '#e0a458',
        idle: '#8a8a92',
        violet: '#a48bff',
        onPrimary: '#161617',
        dot: 'rgba(255,255,255,0.05)',
        shadow: '0 1px 2px rgba(0,0,0,0.35)',
      },
    }

    let C = PALETTES.light
    const paletteListeners = new Set()

    function setPaletteByScheme(scheme) {
      const next = scheme === 'dark' ? PALETTES.dark : PALETTES.light
      if (next === C) return
      C = next
      paletteListeners.forEach((listener) => listener())
    }

    /** Re-render this component when the host theme flips. */
    function usePalette() {
      const [, force] = useState(0)
      useEffect(() => {
        const listener = () => force((value) => value + 1)
        paletteListeners.add(listener)
        return () => {
          paletteListeners.delete(listener)
        }
      }, [])
      return C
    }

    /** Faint dotted canvas, as in the reference screenshots. */
    function dotGrid() {
      return {
        backgroundImage: 'radial-gradient(' + C.dot + ' 1px, transparent 1px)',
        backgroundSize: '22px 22px',
        backgroundPosition: '0 0',
      }
    }

    /**
     * Design tokens lifted from the reference screenshots (SPEC-0002 §3).
     * Colours come from the host aliases above; radii, spacing, type and
     * control sizes are the plugin's own and must not be inlined ad hoc.
     */
    const T = {
      radius: { chip: 6, control: 8, box: 10, card: 12, overlay: 16, pill: 999 },
      space: { xs: 4, sm: 8, md: 12, lg: 16, xl: 20, xxl: 24, page: 24 },
      font: { meta: 11, small: 12, body: 13, sub: 15, title: 17, page: 20, hero: 28 },
      shadow: { card: '0 1px 2px rgba(0,0,0,0.04)', float: '0 8px 24px rgba(0,0,0,0.08)' },
      control: { tab: 32, button: 32, buttonSm: 28, input: 36, icon: 32, avatar: 24 },
      topbar: 56,
      contentMax: 1200,
      panelWidth: { session: 320, context: 420 },
    }

    const pill = {
      display: 'inline-flex',
      alignItems: 'center',
      gap: 6,
      height: T.control.tab,
      padding: '0 12px',
      borderRadius: T.radius.control,
      border: 'none',
      background: 'transparent',
      color: C.sub,
      fontSize: T.font.body,
      fontWeight: 500,
      cursor: 'pointer',
      whiteSpace: 'nowrap',
    }

    /** Capsule segmented tabs: white pill track on a hairline border, active tab inverted. */
    function SegmentedTabs({ items, value, onChange, extra }) {
      return h(
        'div',
        {
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            gap: 2,
            padding: 3,
            borderRadius: T.radius.pill,
            border: '1px solid ' + C.border,
            background: C.layer1,
            maxWidth: '100%',
            overflowX: 'auto',
          },
        },
        items
          .map((item) =>
            h(
              'button',
              {
                key: item.key,
                type: 'button',
                onClick: () => onChange(item.key),
                style: Object.assign({}, pill, {
                  height: T.control.tab - 8,
                  padding: '0 14px',
                  borderRadius: T.radius.pill,
                  background: value === item.key ? C.text : 'transparent',
                  color: value === item.key ? C.onPrimary : C.sub,
                }),
              },
              item.label + (item.count === undefined || item.count === null ? '' : ' ' + item.count),
            ),
          )
          .concat(extra ? [extra] : []),
      )
    }

    const STATUS_NAMES = [
      '需求调研中',
      '待需求分析',
      '需求分析中',
      '需求评审中',
      '待开发',
      '开发中',
      '待测试验证',
      '测试验证中',
      '待UAT',
      'UAT中',
      '待试点',
      '试点中',
      '待上线发版',
      '全国推广中',
      '已关闭',
      '挂起',
      '已丢弃',
    ]

    const WORK_STAGES = [
      { key: 'clarify', label: '需求澄清' },
      { key: 'analysis', label: '需求分析' },
      { key: 'design', label: '流程和原型设计' },
      { key: 'review', label: '需求评审' },
    ]

    function stageFromStatus(status) {
      if (status === '需求调研中' || status === '待需求分析') return 'clarify'
      if (status === '需求分析中') return 'analysis'
      if (status === '需求评审中') return 'review'
      if (!status) return 'clarify'
      const index = STATUS_NAMES.indexOf(status)
      return index >= 3 ? 'review' : 'analysis'
    }

    function stageHint(status, stage) {
      const own = stageFromStatus(status)
      if (own === stage) return ''
      return '当前状态是「' + status + '」，不在本环节'
    }

    async function api(path, init) {      const options = Object.assign({ credentials: 'include', cache: 'no-store' }, init || {})
      options.headers = Object.assign({ 'x-pmdesk-role': actRole }, options.headers || {})
      if (options.method && options.method !== 'GET') {
        options.headers = Object.assign({ 'content-type': 'application/json' }, options.headers || {})
        if (options.body && typeof options.body !== 'string') options.body = JSON.stringify(options.body)
      }
      const response = await fetch(API + path, options)
      let body = null
      try {
        body = await response.json()
      } catch {
        body = {}
      }
      if (!response.ok) {
        const error = new Error(body && body.error ? body.error : 'HTTP ' + response.status)
        error.status = response.status
        error.details = body && body.details
        throw error
      }
      return body
    }

    function useApi(path) {
      const [state, setState] = useState({ loading: Boolean(path), data: null, error: null })
      const [tick, setTick] = useState(0)
      useEffect(() => {
        if (!path) {
          setState({ loading: false, data: null, error: null })
          return undefined
        }
        let alive = true
        setState((prev) => ({ ...prev, loading: true }))
        api(path)
          .then((data) => {
            if (alive) setState({ loading: false, data, error: null })
          })
          .catch((error) => {
            if (alive) setState({ loading: false, data: null, error: error.message })
          })
        return () => {
          alive = false
        }
      }, [path, tick])
      return Object.assign({}, state, { reload: () => setTick((value) => value + 1) })
    }

    const card = {
      background: C.layer1,
      border: '1px solid ' + C.border,
      borderRadius: T.radius.card,
      padding: T.space.lg,
      boxShadow: C.shadow,
    }

    const label = { fontSize: T.font.small, color: C.sub, marginBottom: T.space.xs, display: 'block' }

    function Btn(props) {
      const { children, onClick, disabled, tone, title, busy, small } = props
      const danger = tone === 'danger'
      const primary = tone === 'primary'
      return h(
        'button',
        {
          type: 'button',
          title,
          disabled: disabled || busy,
          onClick,
          style: {
            fontSize: T.font.body,
            fontWeight: 500,
            height: small ? T.control.buttonSm : T.control.button,
            padding: '0 12px',
            borderRadius: T.radius.control,
            border: '1px solid ' + (primary ? 'transparent' : C.border2),
            background: primary ? C.text : C.layer1,
            color: primary ? C.onPrimary : danger ? C.err : C.text,
            cursor: disabled || busy ? 'not-allowed' : 'pointer',
            opacity: disabled ? 0.5 : 1,
            whiteSpace: 'nowrap',
          },
        },
        busy ? '处理中…' : children,
      )
    }

    function Chip(props) {
      const tone = props.tone || C.idle
      return h(
        'span',
        {
          style: {
            fontSize: T.font.meta,
            fontWeight: 500,
            lineHeight: '20px',
            height: 22,
            padding: '0 9px',
            borderRadius: T.radius.pill,
            border: 'none',
            background: tone + '16',
            color: tone,
            whiteSpace: 'nowrap',
          },
        },
        props.children,
      )
    }

    function Section(props) {
      return h('section', { style: { marginBottom: T.space.xl } }, [
        h(
          'h3',
          { key: 'title', style: { fontSize: T.font.sub, fontWeight: 600, margin: '0 0 ' + T.space.md + 'px', color: C.text } },
          props.title,
        ),
        props.children,
      ])
    }

    function statusTone(status) {
      if (!status) return C.idle
      if (status === '已关闭') return C.ok
      if (status === '已丢弃') return C.err
      if (status === '挂起') return C.warn
      return C.brand
    }

    function fmt(value) {
      if (!value) return '—'
      const date = new Date(value)
      if (Number.isNaN(date.getTime())) return String(value)
      return date.toLocaleString('zh-CN', { hour12: false })
    }

    function Notice({ text, tone, onClose }) {
      if (!text) return null
      return h(
        'div',
        {
          style: {
            display: 'flex',
            gap: 8,
            alignItems: 'flex-start',
            padding: '8px 10px',
            marginBottom: 12,
            borderRadius: 6,
            border: '1px solid ' + (tone === 'error' ? '#d6454540' : C.border2),
            color: tone === 'error' ? C.err : C.text,
            background: tone === 'error' ? '#d6454510' : C.layer2,
            fontSize: 12,
            whiteSpace: 'pre-wrap',
          },
        },
        [h('span', { key: 't', style: { flex: 1 } }, text), onClose ? h(Btn, { key: 'x', onClick: onClose }, '关闭') : null],
      )
    }

    function RequirementRow({ requirement, active, onPick }) {
      return h(
        'button',
        {
          type: 'button',
          onClick: () => onPick(requirement.id),
          style: {
            textAlign: 'left',
            padding: '8px 10px',
            borderRadius: 6,
            border: '1px solid ' + (active ? C.brand : 'transparent'),
            background: active ? C.layer2 : 'transparent',
            color: C.text,
            cursor: 'pointer',
          },
        },
        [
          h('div', { key: 'line', style: { display: 'flex', gap: 6, alignItems: 'center' } }, [
            h('span', { key: 'code', style: { fontSize: 11, color: C.sub } }, requirement.code || '待澄清'),
            h(Chip, { key: 'status', tone: statusTone(requirement.status) }, requirement.status),
          ]),
          h('div', { key: 'title', style: { fontSize: 13, marginTop: 2 } }, requirement.title),
        ],
      )
    }

    function RequirementList({ requirements, activeId, onPick }) {
      if (!requirements.length) {
        return h('div', { style: { color: C.sub, fontSize: 12, padding: 8 } }, '还没有需求，先登记一条。')
      }
      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
        requirements.map((requirement) =>
          h(RequirementRow, {
            key: requirement.id,
            requirement,
            active: requirement.id === activeId,
            onPick,
          }),
        ),
      )
    }

    function clarifyAnswer(clarification, field) {
      const answers = clarification && clarification.answers ? clarification.answers : {}
      const entry = answers[field]
      if (entry && typeof entry === 'object') return entry.value === undefined || entry.value === null ? '' : String(entry.value)
      return entry === undefined || entry === null ? '' : String(entry)
    }

    function ClarifyForm({ requirement, pending, onDone, onError }) {
      const clarification = requirement.clarification || {}
      const requester = requirement.requester || {}
      const storedApps = Array.isArray(requirement.involvedApps) ? requirement.involvedApps : []
      const proposed = pending && pending.values ? pending.values : {}
      const proposedRequester = proposed.requester || {}
      const proposedApps = Array.isArray(proposed.involvedApps) ? proposed.involvedApps : []
      const fieldLabels = {
        roles: '角色与岗位', goal: '目标与价值', scope: '范围', boundary: '边界',
        acceptance: '验收口径', requester: '提出方信息', involvedApps: '涉及应用',
      }
      const pendingFields = pending && Array.isArray(pending.fields) ? pending.fields : []
      const [form, setForm] = useState({
        roles: proposed.roles || clarifyAnswer(clarification, 'roles'),
        goal: proposed.goal || clarifyAnswer(clarification, 'goal'),
        scope: proposed.scope || clarifyAnswer(clarification, 'scope'),
        boundary: proposed.boundary || clarifyAnswer(clarification, 'boundary'),
        acceptance: proposed.acceptance || clarifyAnswer(clarification, 'acceptance'),
        enterprise: proposedRequester.enterprise || requester.enterprise || '',
        department: proposedRequester.department || requester.department || '',
        name: proposedRequester.name || requester.name || '',
        level: proposedRequester.level || requester.level || '',
        involvedApps: (proposedApps.length ? proposedApps : storedApps.map((item) => item.name || item)).join(','),
      })
      const [busy, setBusy] = useState(false)
      const [dirty, setDirty] = useState(false)
      const set = (key) => (event) => {
        setDirty(true)
        setForm((prev) => ({ ...prev, [key]: event.target.value }))
      }
      const draftKey = [
        requirement.id,
        pending && pending.proposalId ? pending.proposalId : '',
        requirement.updatedAt || '',
        JSON.stringify(proposed),
      ].join('|')
      useEffect(() => {
        if (dirty) return
        setForm({
          roles: proposed.roles || clarifyAnswer(clarification, 'roles'),
          goal: proposed.goal || clarifyAnswer(clarification, 'goal'),
          scope: proposed.scope || clarifyAnswer(clarification, 'scope'),
          boundary: proposed.boundary || clarifyAnswer(clarification, 'boundary'),
          acceptance: proposed.acceptance || clarifyAnswer(clarification, 'acceptance'),
          enterprise: proposedRequester.enterprise || requester.enterprise || '',
          department: proposedRequester.department || requester.department || '',
          name: proposedRequester.name || requester.name || '',
          level: proposedRequester.level || requester.level || '',
          involvedApps: (proposedApps.length ? proposedApps : storedApps.map((item) => item.name || item)).join(','),
        })
      }, [draftKey, dirty])

      const fields = [
        ['roles', '角色', '谁会用到这个能力'],
        ['goal', '目标', '达成什么业务结果'],
        ['scope', '范围', '包含哪些场景'],
        ['boundary', '边界', '不做什么'],
        ['acceptance', '验收', '怎么算完成'],
      ]

      async function submit() {
        setBusy(true)
        try {
          await api('/requirements/' + requirement.id + '/actions', {
            method: 'POST',
            body: {
              action: 'update_clarification',
              summary: '补充澄清信息（' + Object.keys(form).filter((key) => form[key]).length + ' 项）',
              payload: {
                values: {
                  roles: form.roles,
                  goal: form.goal,
                  scope: form.scope,
                  boundary: form.boundary,
                  acceptance: form.acceptance,
                  requester: {
                    enterprise: form.enterprise,
                    department: form.department,
                    name: form.name,
                    level: form.level,
                  },
                  involvedApps: form.involvedApps,
                },
              },
            },
          })
          announce('澄清信息已写入，缺口已更新。')
          setDirty(false)
          onDone()
        } catch (error) {
          onError(error.message)
        } finally {
          setBusy(false)
        }
      }

      return h('div', { style: { display: 'grid', gap: 8 } }, [
        Object.keys(proposed).length
          ? h(Notice, {
              key: 'pending',
              tone: 'warn',
              text: pendingFields.length
                ? '会话里还有一份待确认的澄清（' + pendingFields.map((field) => fieldLabels[field] || field).join('、') + '）：在左侧会话里回复「确认」即可写入；确认前这些值只是预览。'
                : '会话里待确认的那份澄清与已写入内容一致，不会再拦截入池；如需修改，直接在左侧会话里继续说明。',
            })
          : null,
        ...fields.map(([key, title, hint]) =>
          h('label', { key, style: { display: 'block' } }, [
            h('span', { key: 'l', style: label }, title + ' · ' + hint),
            h('textarea', {
              key: 'v',
              rows: 2,
              value: form[key],
              onChange: set(key),
              style: {
                width: '100%',
                boxSizing: 'border-box',
                fontSize: 12,
                padding: 6,
                borderRadius: 6,
                border: '1px solid ' + C.border2,
                background: C.bg,
                color: C.text,
                resize: 'vertical',
              },
            }),
          ]),
        ),
        h('div', { key: 'org', style: { display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 6 } }, [
          ['enterprise', '企业'],
          ['department', '部门'],
          ['name', '姓名'],
          ['level', '级别'],
        ].map(([key, title]) =>
          h('label', { key }, [
            h('span', { key: 'l', style: label }, '提出方 · ' + title),
            h('input', {
              key: 'v',
              value: form[key],
              onChange: set(key),
              style: {
                width: '100%',
                boxSizing: 'border-box',
                fontSize: 12,
                padding: 6,
                borderRadius: 6,
                border: '1px solid ' + C.border2,
                background: C.bg,
                color: C.text,
              },
            }),
          ]),
        )),
        h('label', { key: 'apps', style: { display: 'block' } }, [
          h('span', { key: 'l', style: label }, '涉及应用 · 逗号分隔'),
          h('input', {
            key: 'v',
            value: form.involvedApps,
            onChange: set('involvedApps'),
            style: {
              width: '100%',
              boxSizing: 'border-box',
              fontSize: 12,
              padding: 6,
              borderRadius: 6,
              border: '1px solid ' + C.border2,
              background: C.bg,
              color: C.text,
            },
          }),
        ]),
        h('div', { key: 'submit', style: { display: 'flex', gap: 8, justifyContent: 'flex-end' } }, [
          h(Btn, { key: 'apply', tone: 'primary', busy, onClick: submit }, '提交澄清提案'),
        ]),
      ])
    }

    function Proposals({ proposals, onApply, onDiscard, busyId }) {
      const [confirmId, setConfirmId] = useState('')
      if (!proposals.length) return h('div', { style: { color: C.sub, fontSize: 12 } }, '没有提案。')
      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
        proposals.map((proposal) =>
          h('div', { key: proposal.id, style: Object.assign({}, card, { padding: 10 }) }, [
            h('div', { key: 'head', style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } }, [
              h('code', { key: 'id', style: { fontSize: 11, color: C.sub } }, proposal.id),
              h(Chip, { key: 'action', tone: C.brand }, proposal.action),
              h(Chip, {
                key: 'status',
                tone: proposal.status === 'pending' ? C.warn : proposal.status === 'applied' ? C.ok : C.idle,
              }, proposal.status),
              h('span', { key: 'src', style: { fontSize: 11, color: C.sub } }, proposal.source || ''),
            ]),
            h('div', { key: 'summary', style: { fontSize: 12, margin: '6px 0' } }, proposal.summary || '（无摘要）'),
            proposal.status === 'pending'
              ? confirmId === proposal.id
                ? h('div', { key: 'actions', style: { display: 'flex', gap: 8, justifyContent: 'flex-end', alignItems: 'center' } }, [
                    h('span', { key: 'warn', style: { fontSize: 11, color: C.warn, marginRight: 'auto' } }, '确认后立即写入，不可撤销。'),
                    h(Btn, { key: 'c', onClick: () => setConfirmId('') }, '取消'),
                    h(Btn, {
                      key: 'a',
                      tone: 'primary',
                      busy: busyId === proposal.id,
                      onClick: () => {
                        setConfirmId('')
                        onApply(proposal.id)
                      },
                    }, '确认写入'),
                  ])
                : h('div', { key: 'actions', style: { display: 'flex', gap: 8, justifyContent: 'flex-end' } }, [
                    h(Btn, { key: 'd', onClick: () => onDiscard(proposal.id), busy: busyId === proposal.id }, '放弃'),
                    h(Btn, { key: 'a', tone: 'primary', onClick: () => setConfirmId(proposal.id) }, '确认写入'),
                  ])
              : null,
          ]),
        ),
      )
    }

    const ACTION_TEMPLATES = {
      generate_analysis: { analysis: { description: '', flows: [], functions: [{ name: '' }], integration: [], acceptance: [] } },
      update_analysis: { analysis: { description: '' } },
      generate_prototype: { pages: [{ name: '', functions: [''] }] },
      revise_prototype: { instruction: '' },
      confirm_prototype: {},
      generate_spec: {},
      publish_spec: {},
      start_review: { reviewers: ['', ''] },
      add_annotation: { section: '', content: '', suggestion: { title: '', detail: '', expected: '' } },
      close_suggestion: { suggestionId: '', note: '' },
      request_change: { reason: '', content: '' },
      schedule: { iterationId: '' },
      link_related: { ids: [] },
    }

    const ACTION_LABELS = {
      generate_analysis: '生成分析版本',
      update_analysis: '更新分析（合并）',
      generate_prototype: '生成原型',
      revise_prototype: '原型改稿',
      confirm_prototype: '确认原型',
      generate_spec: '组装说明书',
      publish_spec: '发布说明书',
      start_review: '发起评审',
      add_annotation: '提交批注/建议（需 reviewer）',
      close_suggestion: '关闭建议',
      request_change: '发起变更',
      schedule: '排入迭代',
      link_related: '关联需求',
    }

    function StageActions({ iterations, busy, onRun, onError }) {
      const [action, setAction] = useState('generate_analysis')
      const [raw, setRaw] = useState(JSON.stringify(ACTION_TEMPLATES.generate_analysis, null, 2))
      const [iterationId, setIterationId] = useState('')

      useEffect(() => {
        if (iterations.length && !iterationId) setIterationId(iterations[0].id)
      }, [iterations, iterationId])

      function pick(next) {
        setAction(next)
        setRaw(JSON.stringify(ACTION_TEMPLATES[next] || {}, null, 2))
      }

      function submit() {
        let payload = {}
        if (raw.trim()) {
          try {
            payload = JSON.parse(raw)
          } catch {
            onError('payload 不是合法 JSON')
            return
          }
        }
        if (action === 'schedule') payload = Object.assign({}, payload, { iterationId: iterationId || payload.iterationId })
        onRun(action, payload)
      }

      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } }, [
        h('div', { key: 'row', style: { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' } }, [
          h(
            'select',
            {
              key: 'a',
              value: action,
              onChange: (event) => pick(event.target.value),
              style: {
                fontSize: 12,
                padding: 6,
                borderRadius: 6,
                border: '1px solid ' + C.border2,
                background: C.bg,
                color: C.text,
              },
            },
            Object.keys(ACTION_TEMPLATES).map((name) => h('option', { key: name, value: name }, ACTION_LABELS[name])),
          ),
          action === 'schedule'
            ? h(
                'select',
                {
                  key: 'it',
                  value: iterationId,
                  onChange: (event) => setIterationId(event.target.value),
                  style: {
                    fontSize: 12,
                    padding: 6,
                    borderRadius: 6,
                    border: '1px solid ' + C.border2,
                    background: C.bg,
                    color: C.text,
                  },
                },
                iterations.length
                  ? iterations.map((item) => h('option', { key: item.id, value: item.id }, item.name + ' · ' + item.status))
                  : h('option', { key: 'none', value: '' }, '暂无迭代'),
              )
            : null,
          h(Btn, { key: 'go', tone: 'primary', busy: busy === action, onClick: submit }, '提交提案并确认'),
        ]),
        h('textarea', {
          key: 'payload',
          rows: 8,
          value: raw,
          spellCheck: false,
          onChange: (event) => setRaw(event.target.value),
          style: {
            width: '100%',
            boxSizing: 'border-box',
            fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace',
            fontSize: 12,
            padding: 8,
            borderRadius: 6,
            border: '1px solid ' + C.border2,
            background: C.bg,
            color: C.text,
          },
        }),
        h(
          'div',
          { key: 'hint', style: { fontSize: 11, color: C.sub } },
          '参数按动作契约填写；提交即走提案闸门（校验通过才写库），被拒时提案标记为 failed 且不产生业务数据。',
        ),
      ])
    }

    function StageProgress({ detail }) {
      const versions = detail.versions || []
      const prototypes = detail.prototypes || []
      const specs = detail.specs || []
      const reviews = detail.reviews || []
      const suggestions = detail.suggestions || []
      const changes = detail.changes || []
      const relations = detail.relations || []
      const latest = versions[0]
      const latestProto = prototypes[0]
      const latestSpec = specs[0]
      const latestReview = reviews[0]
      const line = (key, labelText, value, tone) =>
        h('div', { key, style: { display: 'flex', gap: 8, alignItems: 'center', fontSize: 12 } }, [
          h('span', { key: 'l', style: { color: C.sub, minWidth: 96 } }, labelText),
          tone ? h(Chip, { key: 'v', tone }, value) : h('span', { key: 'v' }, value),
        ])
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } }, [
        line('analysis', '分析版本', latest ? 'V' + latest.version + '（功能 ' + ((latest.analysis && latest.analysis.functions) || []).length + ' 项）' : '尚未生成', latest ? C.ok : C.idle),
        line(
          'proto',
          '原型版本',
          latestProto ? 'V' + latestProto.version + ' · ' + latestProto.status + '（' + (latestProto.pages || []).length + ' 页）' : '尚未生成',
          latestProto ? (latestProto.status === 'confirmed' ? C.ok : C.warn) : C.idle,
        ),
        line('spec', '说明书', latestSpec ? 'V' + latestSpec.version + ' · ' + latestSpec.status : '尚未生成', latestSpec ? (latestSpec.status === 'published' ? C.ok : C.warn) : C.idle),
        line(
          'review',
          '评审',
          latestReview ? '第 ' + latestReview.round + ' 轮 · ' + latestReview.status + '（' + (latestReview.reviewers || []).length + ' 人）' : '尚未发起',
          latestReview ? C.ok : C.idle,
        ),
        line('sugg', '改进建议', suggestions.length ? suggestions.map((item) => item.title + '·' + item.status).join('；') : '无'),
        line('change', '变更', changes.length ? changes.map((item) => item.reason + '·' + (item.grade || '') + '·' + (item.status || '')).join('；') : '无'),
        line('rel', '关联需求', relations.length ? relations.length + ' 条' : '无'),
        line('iter', '所属迭代', detail.iter ? detail.iter : '未排期'),
      ])
    }

    function TabBar({ tab, setTab }) {
      const tabs = [
        ['req', '需求'],
        ['overview', '概览'],
        ['pool', '需求池'],
        ['tracking', '跟进'],
        ['knowledge', '知识库'],
        ['iterations', '迭代'],
      ]
      return h(
        'div',
        { style: { display: 'flex', gap: 4, borderBottom: '1px solid ' + C.border, marginBottom: 12, flexWrap: 'wrap' } },
        tabs.map(([key, text]) =>
          h(
            'button',
            {
              key,
              type: 'button',
              onClick: () => setTab(key),
              style: {
                fontSize: 12,
                padding: '6px 10px',
                border: 'none',
                borderBottom: '2px solid ' + (tab === key ? C.brand : 'transparent'),
                background: 'transparent',
                color: tab === key ? C.brand : C.sub,
                cursor: 'pointer',
              },
            },
            text,
          ),
        ),
      )
    }

    function OverviewPanel({ projectId }) {
      const data = useApi(projectId ? '/projects/' + projectId + '/overview' : '')
      if (data.error) return h(Notice, { text: data.error, tone: 'error' })
      if (!data.data) return h('div', { style: { color: C.sub } }, '加载中…')
      const view = data.data
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12 } }, [
        h('div', { key: 'kpi', style: { display: 'flex', gap: 12, flexWrap: 'wrap' } }, [
          h('div', { key: 'a', style: card }, [h('div', { style: label }, '需求总数'), h('strong', null, String(view.total))]),
          h('div', { key: 'b', style: card }, [h('div', { style: label }, '参与统计'), h('strong', null, String(view.participating))]),
          h('div', { key: 'c', style: card }, [h('div', { style: label }, '完成率'), h('strong', null, view.completion + '%')]),
          h('div', { key: 'd', style: card }, [h('div', { style: label }, '停滞 >7 天'), h('strong', { style: { color: view.stalled ? C.warn : C.text } }, String(view.stalled))]),
        ]),
        h('div', { key: 'cards', style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(120px, 1fr))', gap: 8 } },
          view.cards.map((item) =>
            h('div', { key: item.label, style: Object.assign({}, card, { padding: 8 }) }, [
              h('div', { style: { fontSize: 11, color: C.sub } }, item.label),
              h('strong', { style: { fontSize: 16 } }, String(item.count)),
            ]),
          ),
        ),
        (() => {
          const dim = view.dimensions || {}
          const extra = view.requirementsExtra || dim.requirementsExtra || {}
          const stageLabels = { clarify: '澄清', analysis: '分析', review: '评审', delivered: '已交付' }
          const stageData = {}
          for (const key of Object.keys(dim.requirements && dim.requirements.byStage ? dim.requirements.byStage : {})) {
            stageData[stageLabels[key] || key] = dim.requirements.byStage[key]
          }
          return h('div', { key: 'charts', style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: T.space.md } }, [
            h(BarChart, { key: 's', title: '需求阶段分布', data: stageData }),
            h(BarChart, { key: 'p', title: '优先级分布', data: (dim.requirements && dim.requirements.byPriority) || {}, tone: C.warn }),
            h(BarChart, { key: 'e', title: '按提出企业', data: extra.byEnterprise || {} }),
            h(BarChart, { key: 'pos', title: '按提出岗位', data: extra.byPosition || {}, tone: C.violet }),
          ])
        })(),
        view.stalledItems.length
          ? h(Section, { key: 'stalled', title: '停滞需求' }, view.stalledItems.map((item) =>
              h('div', { key: item.id, style: { fontSize: 12 } }, (item.code || '未编号') + ' · ' + item.title + ' · ' + item.status)))
          : null,
        h(Section, { key: 'weekly', title: '近 7 天' }, [
          h('div', { key: 'w', style: { fontSize: 12, color: C.sub } },
            '登记 ' + view.weekly.intake + ' · 提案写入 ' + view.weekly.applied + ' · 状态变更 ' + view.weekly.status),
        ]),
      ])
    }

    function PoolPanel({ projectId, onPick }) {
      const [keyword, setKeyword] = useState('')
      const [status, setStatus] = useState('')
      const [priority, setPriority] = useState('')
      const query = '?limit=50' + (keyword ? '&keyword=' + encodeURIComponent(keyword) : '') + (status ? '&status=' + encodeURIComponent(status) : '') + (priority ? '&priority=' + priority : '')
      const data = useApi(projectId ? '/projects/' + projectId + '/pool' + query : '')
      const input = { fontSize: 12, padding: 5, borderRadius: 6, border: '1px solid ' + C.border2, background: C.bg, color: C.text }
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } }, [
        h('div', { key: 'filters', style: { display: 'flex', gap: 8, flexWrap: 'wrap' } }, [
          h('input', { key: 'k', placeholder: '标题关键字', value: keyword, onChange: (e) => setKeyword(e.target.value), style: input }),
          h('select', { key: 's', value: status, onChange: (e) => setStatus(e.target.value), style: input },
            [''].concat(STATUS_NAMES).map((name) => h('option', { key: name || 'all', value: name }, name || '全部状态'))),
          h('select', { key: 'p', value: priority, onChange: (e) => setPriority(e.target.value), style: input },
            ['', 'P0', 'P1', 'P2', 'P3'].map((grade) => h('option', { key: grade || 'all', value: grade }, grade || '全部优先级'))),
        ]),
        data.error ? h(Notice, { key: 'err', text: data.error, tone: 'error' }) : null,
        !data.data
          ? h('div', { key: 'l', style: { color: C.sub } }, '加载中…')
          : h('div', { key: 'rows', style: { display: 'flex', flexDirection: 'column', gap: 4 } }, [
              h('div', { key: 'n', style: { fontSize: 11, color: C.sub } }, '共 ' + data.data.total + ' 条（按优先级排序）'),
              data.data.requirements.map((item) =>
                h('button', {
                  key: item.id,
                  type: 'button',
                  onClick: () => onPick(item.id),
                  style: {
                    textAlign: 'left',
                    fontSize: 12,
                    padding: '6px 8px',
                    borderRadius: 6,
                    border: '1px solid ' + C.border,
                    background: C.layer1,
                    color: C.text,
                    cursor: 'pointer',
                  },
                }, [
                  h('code', { key: 'c', style: { color: C.sub, marginRight: 8 } }, item.code || '未编号'),
                  h('span', { key: 't' }, item.title),
                  h('span', { key: 'g', style: { float: 'right', color: C.sub } },
                    (item.priorityGrade || '-') + (item.priorityScore === null ? '' : ' · ' + item.priorityScore + ' 分') + ' · ' + item.status),
                ]),
              ),
            ]),
      ])
    }

    function TrackingPanel({ projectId }) {
      const data = useApi(projectId ? '/projects/' + projectId + '/tracking' : '')
      if (data.error) return h(Notice, { text: data.error, tone: 'error' })
      if (!data.data) return h('div', { style: { color: C.sub } }, '加载中…')
      const view = data.data
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12 } }, [
        h(Section, { key: 'todos', title: '待办' }, ['pm', 'reviewer', 'developer'].map((role) =>
          h('div', { key: role, style: { fontSize: 12, marginBottom: 4 } },
            role + '：' + (view.todos[role] || []).map((item) => (item.code || '未编号') + ' ' + item.kind).join('；') || '')),),
        h('div', { key: 'buckets', style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(160px, 1fr))', gap: 8 } },
          view.buckets.map((bucket) =>
            h('div', { key: bucket.name, style: Object.assign({}, card, { padding: 8 }) }, [
              h('div', { key: 'h', style: { fontSize: 11, color: C.sub } }, bucket.label + '（' + bucket.items.length + '）'),
              bucket.items.map((item) => h('div', { key: item.id, style: { fontSize: 11 } }, item.code || '未编号')),
            ]),
          ),
        ),
      ])
    }

    function KnowledgePanel({ projectId }) {
      const data = useApi(projectId ? '/projects/' + projectId + '/knowledge' : '')
      const files = useApi(projectId ? '/projects/' + projectId + '/outputs' : '')
      const [preview, setPreview] = useState(null)
      const [error, setError] = useState('')
      if (data.error) return h(Notice, { text: data.error, tone: 'error' })
      if (!data.data) return h('div', { style: { color: C.sub } }, '加载中…')
      const view = data.data
      const outputs = (files.data && files.data.outputs) || []
      async function openSpec(item) {
        setError('')
        try {
          const response = await fetch(API + '/specs/' + item.id + '/html', { credentials: 'include', cache: 'no-store', headers: { 'x-pmdesk-role': actRole } })
          if (!response.ok) throw new Error('打开说明书失败：HTTP ' + response.status)
          setPreview({ title: (item.code || '未编号') + ' V' + item.version, html: await response.text() })
        } catch (err) {
          setError(err.message)
        }
      }
      async function openFile(item) {
        setError('')
        if (item.sessionId && openInSidebar(item.sessionId, item.relPath)) return
        try {
          const body = await api('/outputs/' + item.id)
          const content = body.output ? body.output.content : ''
          setPreview({
            title: item.label || item.relPath,
            html: /\.md$/i.test(item.relPath || '') ? markdownToHtml(content) : content,
          })
        } catch (err) {
          setError(err.message)
        }
      }
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } }, [
        h('div', { key: 'counts', style: { fontSize: 12, color: C.sub } },
          '原型 ' + view.counts.prototype + ' · 说明书 ' + view.counts.spec + ' · 流程图 ' + view.counts.flowchart + ' · 产物文件 ' + outputs.length),
        error ? h(Notice, { key: 'e', text: error, tone: 'error' }) : null,
        h('div', { key: 'items', style: { display: 'flex', flexDirection: 'column', gap: 4 } }, view.items.map((item) =>
          h('div', { key: item.id, style: { fontSize: 12, display: 'flex', gap: 8, alignItems: 'center' } }, [
            h(Chip, { key: 'k', tone: C.idle }, item.kind),
            h('code', { key: 'c', style: { color: C.sub } }, item.code || '未编号'),
            h('span', { key: 't', style: { flex: 1 } }, item.title + ' · V' + item.version + ' · ' + item.status),
            item.kind === 'spec' ? h(Btn, { key: 'v', onClick: () => openSpec(item) }, '预览') : null,
          ]),
        )),
        h(Section, { key: 'files', title: '产物文件（DSH 侧栏预览）' }, [
          outputs.length
            ? h('div', { key: 'l', style: { display: 'flex', flexDirection: 'column', gap: 4 } }, outputs.map((item) =>
                h('div', { key: item.id, style: { fontSize: 12, display: 'flex', gap: 8, alignItems: 'center' } }, [
                  h(Chip, { key: 'k', tone: C.idle }, item.kind),
                  h('code', { key: 'c', style: { color: C.sub } }, item.code || '未编号'),
                  h('span', { key: 't', style: { flex: 1 } }, item.label || item.relPath),
                  h(Btn, { key: 'v', small: true, onClick: () => openFile(item) }, '预览'),
                ]),
              ))
            : h(Empty, { key: 'e', text: '还没有产物文件。生成分析、原型或说明书后会自动落盘。' }),
        ]),
        preview
          ? h('div', { key: 'preview', style: Object.assign({}, card, { maxHeight: 520, overflow: 'auto' }) }, [
              h('div', { key: 'h', style: { display: 'flex', justifyContent: 'space-between' } }, [
                h('strong', { key: 't', style: { fontSize: 12 } }, preview.title),
                h(Btn, { key: 'x', onClick: () => setPreview(null) }, '关闭'),
              ]),
              h('div', { key: 'html', style: { marginTop: 8 }, dangerouslySetInnerHTML: { __html: preview.html } }),
            ])
          : null,
      ])
    }

    function IterationsPanel({ projectId }) {
      const list = useApi(projectId ? '/projects/' + projectId + '/iterations' : '')
      const [name, setName] = useState('')
      const [capacity, setCapacity] = useState(10)
      const [detail, setDetail] = useState(null)
      const [error, setError] = useState('')
      const [busy, setBusy] = useState('')
      const input = { fontSize: 12, padding: 5, borderRadius: 6, border: '1px solid ' + C.border2, background: C.bg, color: C.text }
      async function run(label, task) {
        setBusy(label)
        setError('')
        try {
          await task()
          list.reload()
        } catch (err) {
          setError(err.message)
        } finally {
          setBusy('')
        }
      }
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } }, [
        h('div', { key: 'new', style: { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' } }, [
          h('input', { key: 'n', placeholder: '迭代名称', value: name, onChange: (e) => setName(e.target.value), style: input }),
          h('input', { key: 'c', type: 'number', min: 1, value: capacity, onChange: (e) => setCapacity(Number(e.target.value) || 1), style: Object.assign({ width: 90 }, input) }),
          h(Btn, {
            key: 'add',
            tone: 'primary',
            busy: busy === 'create',
            onClick: () => run('create', async () => {
              if (!name.trim()) throw new Error('迭代名称不能为空')
              await api('/projects/' + projectId + '/iterations', { method: 'POST', body: { name: name.trim(), capacityDays: capacity } })
              setName('')
            }),
          }, '新建迭代'),
        ]),
        error ? h(Notice, { key: 'e', text: error, tone: 'error' }) : null,
        !list.data ? h('div', { key: 'l', style: { color: C.sub } }, '加载中…') : h('div', { key: 'rows', style: { display: 'flex', flexDirection: 'column', gap: 6 } },
          (list.data.iterations || []).map((item) => h('div', { key: item.id, style: Object.assign({}, card, { padding: 8 }) }, [
            h('div', { key: 'h', style: { display: 'flex', gap: 8, alignItems: 'center' } }, [
              h('strong', { key: 'n', style: { fontSize: 12 } }, item.name),
              h(Chip, { key: 's', tone: item.status === 'released' ? C.ok : C.warn }, item.status),
              h('span', { key: 'c', style: { fontSize: 11, color: C.sub } }, '容量 ' + item.capacityDays + ' 人日'),
              h(Btn, {
                key: 'd',
                onClick: () => run('detail', async () => {
                  setDetail(await api('/projects/' + projectId + '/iterations/' + item.id))
                }),
              }, '查看'),
              h(Btn, {
                key: 'r',
                tone: 'primary',
                busy: busy === 'release-' + item.id,
                onClick: () => run('release-' + item.id, async () => {
                  await api('/projects/' + projectId + '/iterations/' + item.id + '/release', { method: 'POST', body: {} })
                }),
              }, '发布'),
            ]),
            detail && detail.iteration && detail.iteration.id === item.id
              ? h('div', { key: 'body', style: { fontSize: 12, marginTop: 6, color: C.sub } },
                  '计划 ' + detail.plannedDays + ' / 容量 ' + detail.iteration.capacityDays + ' 人日' +
                  (detail.overCapacity ? ' · 超容量' : '') + ' · 需求 ' + detail.requirements.length +
                  (detail.blockers.length ? ' · 阻断 ' + detail.blockers.length : ''))
              : null,
          ])),
        ),
      ])
    }

    /**
     * Artifact files materialized under the Session workspace, opened through
     * the DSH right Sidebar. This is the preview path that survives reloads and
     * does not depend on our own HTTP route being reachable from the WebView.
     */
    function OutputsCard({ detail, onError, compact, onOpen }) {
      const [busy, setBusy] = useState('')
      const [local, setLocal] = useState(null)
      const [preview, setPreview] = useState(null)
      const [previewBusy, setPreviewBusy] = useState(false)
      const requirementId = detail && detail.requirement ? detail.requirement.id : ''
      const outputs = (local && local.outputs) || (detail && detail.outputs) || []
      const sessionId = (local && local.sessionId) || (detail && detail.sessionId) || ''

      async function sync() {
        if (!requirementId) return
        setBusy('sync')
        try {
          const body = await api('/requirements/' + requirementId + '/outputs/sync', { method: 'POST', body: {} })
          setLocal(body)
        } catch (error) {
          onError(error.message)
        } finally {
          setBusy('')
        }
      }

      async function openInline(item) {
        setPreviewBusy(true)
        try {
          const body = await api('/outputs/' + item.id)
          setPreview({ item, content: body.output ? body.output.content : '' })
        } catch (error) {
          onError(error.message)
        } finally {
          setPreviewBusy(false)
        }
      }

      function previewFile(item) {
        if (sessionId && openInSidebar(sessionId, item.relPath)) return
        openInline(item)
      }

      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } }, [
        h('div', { key: 'head', style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } }, [
          h('span', { key: 'n', style: { fontSize: 12, color: C.sub } }, '产物文件 ' + outputs.length + ' 个 · 存放在会话工作区'),
          h('span', { key: 's', style: { fontSize: 11, color: sessionId ? C.ok : C.warn } }, sessionId ? '会话已绑定' : '未绑定会话，无法预览'),
          h(Btn, { key: 'sync', small: true, busy: busy === 'sync', onClick: sync }, '同步产物文件'),
        ]),
        outputs.length
          ? h('div', { key: 'list', style: { display: 'flex', flexDirection: 'column', gap: 6 } },
              outputs.map((item) => h('div', { key: item.id, style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } }, [
                h(Chip, { key: 'k', tone: C.idle }, item.kind),
                h('span', { key: 'l', style: { fontSize: 12, flex: 1, minWidth: 160 } }, item.label || item.relPath),
                item.edited ? h(Chip, { key: 'e', tone: C.warn }, '已编辑') : null,
                compact ? null : h('span', { key: 'p', style: { fontSize: 11, color: C.sub } }, item.relPath),
                onOpen && String(item.relPath || '').toLowerCase().endsWith('.md')
                  ? h(Btn, { key: 'o', small: true, onClick: () => onOpen(item) }, '查看/编辑')
                  : null,
                h(Btn, { key: 'v', small: true, busy: previewBusy && preview && preview.item.id === item.id, onClick: () => previewFile(item) }, '预览'),
              ])))
          : h(Empty, { key: 'e', text: '还没有产物文件。生成分析、原型或说明书后会自动落盘。' }),
        preview
          ? h(Modal, {
              key: 'pv',
              wide: true,
              title: preview.item.label || preview.item.relPath,
              onClose: () => setPreview(null),
              footer: sessionId ? h(Btn, { small: true, onClick: () => { if (openInSidebar(sessionId, preview.item.relPath)) setPreview(null) } }, '在侧栏打开') : null,
            }, [
              /\.md$/i.test(preview.item.relPath || '')
                ? h('div', { key: 'md', style: { fontSize: 13, lineHeight: 1.75 }, dangerouslySetInnerHTML: { __html: markdownToHtml(preview.content || '') } })
                : h('div', { key: 'html', style: { maxHeight: '62vh', overflow: 'auto' }, dangerouslySetInnerHTML: { __html: preview.content || '' } }),
            ])
          : null,
      ])
    }

    function Artifacts({ detail, projectId, onRefresh, onError, busy }) {
      const [reason, setReason] = useState('')
      const [manualGrade, setManualGrade] = useState('')
      const [error, setError] = useState('')
      const [preview, setPreview] = useState(null)
      const specs = detail.specs || []
      const reviews = detail.reviews || []
      const changes = detail.changes || []
      const latestSpec = specs[0]
      const openReview = reviews.find((item) => item.status === 'open')
      const openChanges = changes.filter((item) => item.status === 'open')
      async function act(label, task) {
        setError('')
        try {
          await task()
          onRefresh()
        } catch (err) {
          setError(err.message)
          if (onError) onError(err.message)
        }
      }
      async function openSpec() {
        setError('')
        try {
          const response = await fetch(API + '/specs/' + latestSpec.id + '/html', { credentials: 'include', cache: 'no-store', headers: { 'x-pmdesk-role': actRole } })
          if (!response.ok) throw new Error('打开说明书失败：HTTP ' + response.status)
          setPreview({ title: '说明书 V' + latestSpec.version, html: await response.text() })
        } catch (err) {
          setError(err.message)
        }
      }
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } }, [
        h('div', { key: 'prio', style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' } }, [
          h(Btn, {
            key: 'p',
            busy: busy === 'priority',
            onClick: () => act('priority', () => api('/requirements/' + detail.requirement.id + '/priority', {
              method: 'POST',
              body: Object.assign({ values: {} }, manualGrade ? { grade: manualGrade, reason } : {}),
            })),
          }, '按材料重新评分'),
          h('select', {
            key: 'g',
            value: manualGrade,
            onChange: (e) => setManualGrade(e.target.value),
            style: { fontSize: 11, padding: 4, borderRadius: 6, border: '1px solid ' + C.border2, background: C.bg, color: C.text },
          }, ['', 'P0', 'P1', 'P2', 'P3'].map((grade) => h('option', { key: grade || 'auto', value: grade }, grade || '自动评级'))),
          manualGrade
            ? h('input', { key: 'r', placeholder: '人工调整理由（必填）', value: reason, onChange: (e) => setReason(e.target.value), style: { fontSize: 11, padding: 4, borderRadius: 6, border: '1px solid ' + C.border2, background: C.bg, color: C.text } })
            : null,
          detail.requirement.priority_json
            ? h('span', { key: 'cur', style: { fontSize: 11, color: C.sub } }, '当前优先级：' + (() => { try { return JSON.parse(detail.requirement.priority_json).grade || '-' } catch { return '-' } })())
            : null,
        ]),
        latestSpec
          ? h('div', { key: 'spec', style: { display: 'flex', gap: 6, alignItems: 'center' } }, [
              h('span', { key: 'l', style: { fontSize: 11, color: C.sub } }, '说明书 V' + latestSpec.version + ' · ' + latestSpec.status),
              h(Btn, { key: 'v', onClick: openSpec }, '预览'),
            ])
          : null,
        openReview
          ? h('div', { key: 'review', style: { display: 'flex', gap: 6, alignItems: 'center' } }, [
              h('span', { key: 'l', style: { fontSize: 11, color: C.sub } }, '第 ' + openReview.round + ' 轮评审 · ' + openReview.status),
              h(Btn, {
                key: 'pass',
                tone: 'primary',
                onClick: () => act('conclude', () => api('/reviews/' + openReview.id + '/conclude', { method: 'POST', body: { conclusion: '通过' } })),
              }, '评审通过'),
              h(Btn, {
                key: 'fail',
                onClick: () => act('conclude', () => api('/reviews/' + openReview.id + '/conclude', { method: 'POST', body: { conclusion: '不通过' } })),
              }, '评审不通过'),
            ])
          : null,
        openChanges.length
          ? h('div', { key: 'changes', style: { display: 'flex', flexDirection: 'column', gap: 4 } }, openChanges.map((item) =>
              h('div', { key: item.id, style: { display: 'flex', gap: 6, alignItems: 'center', fontSize: 12 } }, [
                h('span', { key: 't', style: { flex: 1 } }, item.reason + ' · ' + (item.grade || '未分级')),
                h(Btn, { key: 'a', onClick: () => act('change', () => api('/changes/' + item.id + '/handle', { method: 'POST', body: { handling: 'applied' } })) }, '应用'),
                h(Btn, { key: 'r', onClick: () => act('change', () => api('/changes/' + item.id + '/handle', { method: 'POST', body: { handling: 'review' } })) }, '评审确认'),
                h(Btn, { key: 'j', onClick: () => act('change', () => api('/changes/' + item.id + '/handle', { method: 'POST', body: { handling: 'rejected' } })) }, '驳回'),
              ]),
            ))
          : null,
        error ? h('div', { key: 'e', style: { fontSize: 11, color: C.err } }, error) : null,
        preview
          ? h('div', { key: 'preview', style: Object.assign({}, card, { maxHeight: 520, overflow: 'auto' }) }, [
              h('div', { key: 'h', style: { display: 'flex', justifyContent: 'space-between' } }, [
                h('strong', { key: 't', style: { fontSize: 12 } }, preview.title),
                h(Btn, { key: 'x', onClick: () => setPreview(null) }, '关闭'),
              ]),
              h('div', { key: 'html', style: { marginTop: 8 }, dangerouslySetInnerHTML: { __html: preview.html } }),
            ])
          : null,
      ])
    }

    function IterationPlanPage({ iterationId, projectId, onBack }) {
      const detail = useApi('/projects/' + projectId + '/iterations/' + iterationId)
      const candidates = useApi('/projects/' + projectId + '/iterations/' + iterationId + '/candidates')
      const [notice, setNotice] = useState(null)
      const [busy, setBusy] = useState('')

      async function assign(id, join) {
        setBusy(id); setNotice(null)
        try {
          await api('/requirements/' + id + '/iteration', { method: 'POST', body: join ? { iterationId } : {} })
          if (detail.reload) detail.reload()
          if (candidates.reload) candidates.reload()
        } catch (error) {
          setNotice({ text: error.message, tone: 'error' })
        } finally {
          setBusy('')
        }
      }

      const it = detail.data ? detail.data.iteration || {} : {}
      const planned = detail.data ? detail.data.requirements || [] : []
      const pool = candidates.data ? candidates.data.candidates || [] : []

      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: T.space.md, maxWidth: T.contentMax, width: '100%', margin: '0 auto' } }, [
        h('div', { key: 'head', style: rowCss }, [
          h(Btn, { key: 'b', small: true, onClick: onBack }, '← 返回'),
          h('strong', { key: 't', style: { fontSize: T.font.title } }, '规划迭代 · ' + (it.name || '')),
          h('span', { key: 'c', style: { fontSize: 11, color: C.sub } }, '已排 ' + planned.length + ' 个需求 · 容量 ' + (it.capacityDays || 0) + ' 人日'),
        ]),
        notice ? h(Notice, { key: 'n', text: notice.text, tone: notice.tone }) : null,
        h(Section, { key: 'in', title: '已在本迭代（' + planned.length + '）' }, planned.length
          ? planned.map((item) => h('div', { key: item.id, style: Object.assign({}, card, { padding: 8 }) }, [
              h('div', { style: rowCss }, [
                h('code', { key: 'c', style: { fontSize: 11, color: C.sub } }, item.code || '未编号'),
                h('span', { key: 't', style: { flex: 1, fontSize: 12 } }, item.title),
                h(Chip, { key: 's', tone: statusTone(item.status) }, item.status),
                h(Btn, { key: 'rm', small: true, busy: busy === item.id, onClick: () => assign(item.id, false) }, '移出'),
              ]),
            ]))
          : h(Empty, { text: '还没有需求进入这个迭代。' })),
        h(Section, { key: 'pool', title: '可加入的需求（' + pool.length + '）' }, pool.length
          ? pool.map((item) => h('div', { key: item.id, style: Object.assign({}, card, { padding: 8 }) }, [
              h('div', { style: rowCss }, [
                h('code', { key: 'c', style: { fontSize: 11, color: C.sub } }, item.code || '未编号'),
                h('span', { key: 't', style: { flex: 1, fontSize: 12 } }, item.title),
                h(Chip, { key: 's', tone: statusTone(item.status) }, item.status),
                item.iterationName ? h('span', { key: 'o', style: { fontSize: 11, color: C.sub } }, '当前：' + item.iterationName) : null,
                h(Btn, { key: 'add', small: true, tone: 'primary', busy: busy === item.id, onClick: () => assign(item.id, true) }, '加入'),
              ]),
            ]))
          : h(Empty, { text: '没有可加入的需求。' })),
      ])
    }

    function IterationDetailPage({ iterationId, projectId, onBack, onPlan }) {
      const detail = useApi('/projects/' + projectId + '/iterations/' + iterationId)
      const analysis = useApi('/iterations/' + iterationId + '/analysis')
      const specs = useApi('/iterations/' + iterationId + '/specs')
      const [notice, setNotice] = useState(null)
      const [busy, setBusy] = useState('')
      const [meta, setMeta] = useState(null)
      const [advanceTo, setAdvanceTo] = useState('')

      useEffect(() => {
        if (!detail.data) return
        const it = detail.data.iteration || {}
        setMeta({ purpose: it.purpose || '', scope: it.scope || {}, roles: it.roles || {} })
      }, [detail.data])

      async function run(key, task) {
        setBusy(key); setNotice(null)
        try {
          await task()
          if (detail.reload) detail.reload()
          if (analysis.reload) analysis.reload()
          if (specs.reload) specs.reload()
        } catch (err) {
          setNotice({ text: err.message, tone: 'error' })
        } finally {
          setBusy('')
        }
      }

      const it = detail.data ? detail.data.iteration || {} : null
      const planned = detail.data ? detail.data.plannedDays : 0
      const capacity = it ? it.capacityDays : 0
      const rows = detail.data ? detail.data.requirements || [] : []
      const specList = specs.data ? specs.data.specs || [] : []
      const stat = analysis.data ? analysis.data.analysis || analysis.data : null

      const roleRow = (key, label) => h(Field, { key, label }, h('input', {
        value: (meta && meta.roles && meta.roles[key]) || '',
        onChange: (event) => setMeta((prev) => ({ ...prev, roles: Object.assign({}, prev.roles, { [key]: event.target.value }) })),
        style: Object.assign({ width: '100%' }, inputCss),
      }))

      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: T.space.lg, maxWidth: T.contentMax, width: '100%', margin: '0 auto' } }, [
        h('div', { key: 'head', style: Object.assign({}, card, { display: 'flex', flexDirection: 'column', gap: 8 }) }, [
          h('div', { key: 'r1', style: rowCss }, [
            h(Btn, { key: 'b', small: true, onClick: onBack }, '← 返回'),
            h('strong', { key: 'n', style: { fontSize: T.font.title } }, it ? it.name : '迭代详情'),
            it ? h(Chip, { key: 's', tone: it.status === 'released' ? C.ok : C.warn }, it.status) : null,
            h('span', { key: 'd', style: { fontSize: 11, color: C.sub } }, it ? (it.startDate || '未定') + ' → ' + (it.endDate || '未定') : ''),
            h('span', { key: 'sp', style: { flex: 1 } }),
            h('span', { key: 'p', style: { fontSize: 11, color: C.sub } }, '已排 ' + planned + ' / 容量 ' + capacity + ' 人日'),
          ]),
          notice ? h(Notice, { key: 'msg', text: notice.text, tone: notice.tone }) : null,
        ]),
        h(Section, { key: 'meta', title: '基本信息与角色' }, meta ? [
          h(Field, { key: 'p', label: '迭代目的' }, h('textarea', {
            rows: 2,
            value: meta.purpose,
            onChange: (event) => setMeta((prev) => Object.assign({}, prev, { purpose: event.target.value })),
            style: Object.assign({ width: '100%' }, inputCss),
          })),
          h('div', { key: 'roles', style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: T.space.sm } }, [
            roleRow('pm', '产品经理'), roleRow('tech', '研发负责人'), roleRow('test', '测试负责人'), roleRow('implement', '实施负责人'),
          ]),
          h('div', { key: 'save' }, h(Btn, {
            tone: 'primary',
            busy: busy === 'meta',
            onClick: () => run('meta', () => api('/iterations/' + iterationId + '/meta', {
              method: 'POST',
              body: { purpose: meta.purpose, roles: meta.roles, scope: meta.scope },
            })),
          }, '保存')),
        ] : [h(Spinner, { key: 's' })]),
        h(Section, { key: 'reqs', title: '关联需求（' + rows.length + '）' }, [
          h('div', { key: 'bar', style: rowCss }, [
            onPlan ? h(Btn, { key: 'plan', onClick: onPlan }, '规划 / 关联新需求') : null,
            h('span', { key: 'sp', style: { flex: 1 } }),
            h('select', { key: 'to', value: advanceTo, onChange: (e) => setAdvanceTo(e.target.value), style: inputCss },
              [h('option', { key: '', value: '' }, '统一更新为…')].concat(STATUS_NAMES.map((name) => h('option', { key: name, value: name }, name)))),
            h(Btn, { key: 'adv', busy: busy === 'adv', onClick: () => run('adv', async () => {
              if (!advanceTo) throw new Error('先选择目标状态')
              const body = await api('/iterations/' + iterationId + '/advance', { method: 'POST', body: { to: advanceTo } })
              setAdvanceTo('')
              setNotice({ text: '统一更新：成功 ' + (body.succeeded || 0) + ' 条，失败 ' + (body.failed || 0) + ' 条', tone: body.failed ? 'warn' : 'ok' })
            }) }, '应用'),
          ]),
          ...(rows.length
            ? rows.map((item) => h('div', { key: item.id, style: Object.assign({}, card, { padding: 10 }) }, [
                h('div', { style: rowCss }, [
                  h('code', { key: 'c', style: { fontSize: 11, color: C.sub } }, item.code || '未编号'),
                  h('span', { key: 't', style: { fontSize: 13 } }, item.title),
                  h(Chip, { key: 's', tone: statusTone(item.status) }, item.status),
                ]),
              ]))
            : [h(Empty, { key: 'e', text: '还没有需求进入这个迭代。' })]),
        ]),
        h(Section, { key: 'spec', title: '迭代说明书' }, [
          h('div', { key: 'bar', style: rowCss }, [
            h(Btn, {
              key: 'g', tone: 'primary', busy: busy === 'gen',
              onClick: () => run('gen', async () => {
                const body = await api('/iterations/' + iterationId + '/specs', { method: 'POST', body: {} })
                const id = body.spec && body.spec.id
                if (id) await api('/iterations/' + iterationId + '/specs/' + id + '/publish', { method: 'POST', body: {} })
              }),
            }, '生成并发布'),
          ]),
          specList.length
            ? specList.map((spec) => h('div', { key: spec.id, style: Object.assign({}, card, { padding: 10 }) }, [
                h('div', { style: rowCss }, [
                  h('span', { key: 'v', style: { fontSize: 12 } }, 'v' + spec.version),
                  h(Chip, { key: 's', tone: spec.status === 'published' ? C.ok : C.warn }, spec.status + (spec.stale ? ' · 已过期' : '')),
                  h('span', { key: 'sp', style: { flex: 1 } }),
                  h('a', { key: 'h', href: API + '/iterations/' + iterationId + '/specs/' + spec.id + '/export?format=html', target: '_blank', rel: 'noopener', style: { fontSize: 11 } }, 'HTML'),
                  h('a', { key: 'm', href: API + '/iterations/' + iterationId + '/specs/' + spec.id + '/export?format=md', target: '_blank', rel: 'noopener', style: { fontSize: 11 } }, 'MD'),
                  h('a', { key: 'd', href: API + '/iterations/' + iterationId + '/specs/' + spec.id + '/export?format=docx', target: '_blank', rel: 'noopener', style: { fontSize: 11 } }, 'Word'),
              h(Btn, { key: 'pv', small: true, busy: busy === 'preview', onClick: () => run('preview', async () => {
                const body = await api('/iterations/' + iterationId + '/specs/' + spec.id + '/materialize', { method: 'POST', body: { format: 'html' } })
                if (!openInSidebar(body.file.sessionId, body.file.relPath)) {
                  setNotice({ text: '已生成 ' + body.file.relPath + '，但侧栏没有接受这个文件地址（需要该迭代下至少一条需求已绑定会话）', tone: 'warn' })
                }
              }) }, '在侧栏预览'),
                ]),
              ]))
            : [h(Empty, { key: 'e', text: '还没有生成迭代说明书；发布前必须有一份已发布且未过期的说明书。' })],
        ]),
        h(Section, { key: 'analysis', title: '迭代分析（确定性）' }, stat
          ? [
              h('div', { key: 'k', style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: T.space.sm } }, [
                ['需求总数', stat.totals ? stat.totals.requirements : 0],
                ['缺口分析', (stat.missingAnalysis || []).length],
                ['风险项', (stat.risks || []).length],
              ].map(([label, value]) => h('div', { key: label, style: Object.assign({}, card, { padding: 10 }) }, [
                h('div', { key: 'l', style: { fontSize: 11, color: C.sub } }, label),
                h('div', { key: 'v', style: { fontSize: 18, fontWeight: 600 } }, String(value)),
              ]))),
              (stat.risks || []).length
                ? h('div', { key: 'r', style: { fontSize: 12, color: C.warn } }, (stat.risks || []).map((risk) => risk.code).join(' · '))
                : null,
            ]
          : [h(Spinner, { key: 's' })])
      ])
    }

    function TabPanels({ tab, projectId, onPick, onOpenIteration }) {
      if (!projectId) return h(Notice, { text: '先选择一个项目', tone: 'warn' })
      if (tab === 'overview') return h(OverviewPanel, { projectId })
      if (tab === 'pool') return h(PoolPanel, { projectId, onPick })
      if (tab === 'tracking') return h(TrackingPanel, { projectId })
      if (tab === 'knowledge') return h(KnowledgePanel, { projectId })
      if (tab === 'iterations') return h(IterationsPanel, { projectId, onOpenIteration })
      return null
    }

    function ConfirmPoolButton({ busy, onConfirm }) {
      const [armed, setArmed] = useState(false)
      if (!armed) {
        return h(Btn, { tone: 'primary', busy, onClick: () => setArmed(true) }, '确认入池（分配编号）')
      }
      return h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } }, [
        h('span', { key: 'w', style: { fontSize: 11, color: C.warn } }, '确认后立即分配需求编号并冻结澄清信息，不可撤销。'),
        h(Btn, { key: 'c', onClick: () => setArmed(false) }, '取消'),
        h(Btn, {
          key: 'a',
          tone: 'primary',
          busy,
          onClick: () => {
            setArmed(false)
            onConfirm()
          },
        }, '确认入池'),
      ])
    }

    // The workbench lives inside a requirement session (conversation.view).
    const STAGE_PROMPTS = {
      clarify: [
        { label: '开始澄清', text: '请使用 prd-discovery 技能，针对当前需求的澄清缺口逐项提问（一次最多 4 个问题），并给出建议答案。' },
        { label: '追问边界', text: '请使用 grill-me 技能，就“边界（不做什么）”逐条追问，直到可以验收。' },
      ],
      analysis: [
        { label: '生成分析初稿', text: '请先使用 prd-context 技能整理上下文，再用 prd-analysis 技能生成分析初稿，并以 generate_analysis 提案提交。' },
        { label: '补充设计规范', text: '请使用 prd-design-spec 技能，把当前分析中的界面与交互决策整理成设计规范，并以 update_analysis 提案提交。' },
      ],
      design: [
        { label: '生成流程图', text: '请使用 prd-visuals 技能，基于最新分析版本生成流程图，并以提案提交 HTML 产物。' },
        { label: '生成原型', text: '请使用 prd-prototype 技能，按功能清单生成界面原型（每页覆盖默认/空/加载/错误/无权限五态），并以 generate_prototype 提案提交。' },
      ],
      review: [
        { label: '质量预检', text: '请使用 prd-quality 技能，按完整性/一致性/可验收性/安全性检查当前产物，列出阻断项。' },
        { label: '发起评审', text: '请汇总当前分析版本与说明书版本，准备 start_review 提案，评审人不少于 2 人。' },
      ],
    }

    function StatusMenu({ transitions, busy, onPick }) {
      const list = Array.isArray(transitions) ? transitions : []
      return h('select', {
        value: '',
        disabled: busy === 'advance_status',
        onChange: (event) => {
          const to = event.target.value
          if (!to) return
          const next = list.find((item) => item.to === to)
          if (next) onPick(next)
          event.target.value = ''
        },
        style: {
          fontSize: 12,
          height: T.control.button,
          padding: '0 10px',
          borderRadius: T.radius.control,
          border: '1px solid ' + C.border2,
          background: C.layer1,
          color: C.text,
        },
      }, [h('option', { key: '', value: '' }, '状态跟进')].concat(
        list.map((item) => h('option', { key: item.to, value: item.to, disabled: !item.allowed }, item.label + (item.allowed ? '' : '（门禁未过）'))),
      ))
    }

    /** Draggable divider between the session pane and the structured column. */
    function Splitter({ onStart, onReset, onStep }) {
      return h('div', {
        role: 'separator',
        'aria-orientation': 'vertical',
        'aria-label': '调整会话栏宽度',
        tabIndex: 0,
        title: '拖动调整宽度 · 双击复位 · ←/→ 微调',
        onPointerDown: (event) => {
          event.preventDefault()
          if (onStart) onStart()
        },
        onDoubleClick: onReset,
        onKeyDown: (event) => {
          if (event.key === 'ArrowLeft') {
            event.preventDefault()
            onStep(-16)
          } else if (event.key === 'ArrowRight') {
            event.preventDefault()
            onStep(16)
          } else if (event.key === 'Home') {
            event.preventDefault()
            onReset()
          }
        },
        style: {
          width: 6,
          flexShrink: 0,
          alignSelf: 'stretch',
          cursor: 'col-resize',
          background: C.border,
          outlineOffset: '-3px',
        },
      })
    }

    /**
     * Read/Edit one Markdown artifact next to the conversation. The file is the
     * source of truth: the agent writes it through its workspace tools, humans
     * write it through `PUT /outputs/:id`, and both show up here within a poll.
     */
    function DocPanel({ outputId, sessionId, onClose, onError, onSaved }) {
      const [doc, setDoc] = useState(null)
      const [draft, setDraft] = useState('')
      const [mode, setMode] = useState('preview')
      const [dirty, setDirty] = useState(false)
      const [stale, setStale] = useState(false)
      const [busy, setBusy] = useState('')
      const dirtyRef = useRef(false)
      const docRef = useRef(null)

      useEffect(() => {
        dirtyRef.current = dirty
      }, [dirty])

      useEffect(() => {
        let alive = true
        setDoc(null)
        docRef.current = null
        setDraft('')
        setDirty(false)
        setStale(false)
        api('/outputs/' + outputId)
          .then((body) => {
            if (!alive) return
            setDoc(body.output)
            docRef.current = body.output
            setDraft(body.output.content || '')
          })
          .catch((err) => {
            if (alive) onError(err.message)
          })
        return () => {
          alive = false
        }
      }, [outputId])

      useEffect(() => {
        const timer = setInterval(async () => {
          try {
            const body = await api('/outputs/' + outputId)
            const next = body.output
            const previous = docRef.current
            docRef.current = next
            setDoc(next)
            if (previous && next.content !== previous.content) {
              if (dirtyRef.current) {
                setStale(true)
              } else {
                setDraft(next.content || '')
                setStale(false)
              }
            }
          } catch (error) {
            /* transient polling failure */
          }
        }, 2500)
        return () => clearInterval(timer)
      }, [outputId])

      async function save() {
        setBusy('save')
        try {
          const baseUpdatedAt = docRef.current && docRef.current.updatedAt
          const body = await api('/outputs/' + outputId, { method: 'PUT', body: { content: draft, baseUpdatedAt } })
          setDoc(body.output)
          docRef.current = body.output
          setDirty(false)
          setStale(false)
          if (onSaved) onSaved()
        } catch (error) {
          if (error.status === 409) {
            setStale(true)
            onError('这份文档已被更新，请先点「有新版本，载入」再保存')
          } else {
            onError(error.message)
          }
        } finally {
          setBusy('')
        }
      }

      function openSidebar() {
        if (!doc) return
        if (!openInSidebar(sessionId, doc.relPath)) onError('侧栏预览不可用：' + doc.relPath)
      }

      return h('section', {
        style: {
          border: '1px solid ' + C.border,
          borderRadius: 12,
          background: C.layer1,
          display: 'flex',
          flexDirection: 'column',
          flexShrink: 0,
          overflow: 'hidden',
        },
      }, [
        h('div', { key: 'head', style: { display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', borderBottom: '1px solid ' + C.border, flexWrap: 'wrap' } }, [
          h('strong', { key: 't', style: { fontSize: 12 } }, doc ? doc.label || doc.relPath : '文档'),
          doc && doc.edited ? h(Chip, { key: 'e', tone: C.warn }, '已手动编辑') : null,
          stale ? h(Chip, { key: 's', tone: C.warn }, '有新版本，未覆盖') : null,
          dirty ? h(Chip, { key: 'd', tone: C.idle }, '未保存') : null,
          h('span', { key: 'sp', style: { flex: 1 } }),
          h(SegmentedTabs, {
            key: 'mode',
            items: [{ key: 'preview', label: '预览' }, { key: 'source', label: '源码' }],
            value: mode,
            onChange: setMode,
          }),
          h(Btn, { key: 'save', small: true, tone: 'primary', disabled: !doc || !dirty, busy: busy === 'save', onClick: save }, '保存'),
          h(Btn, { key: 'side', small: true, disabled: !doc, onClick: openSidebar }, '在侧栏打开'),
          h(Btn, { key: 'x', small: true, onClick: onClose }, '关闭'),
        ]),
        h('div', { key: 'body', style: { maxHeight: '46vh', overflow: 'auto', padding: '10px 14px' } }, [
          !doc
            ? h('div', { key: 'l', style: { color: C.sub, fontSize: 12 } }, '加载中…')
            : mode === 'preview'
              ? h('div', { key: 'p' }, [renderDocument(draft)])
              : h('textarea', {
                  key: 'ta',
                  value: draft,
                  spellCheck: false,
                  onChange: (event) => {
                    setDraft(event.target.value)
                    setDirty(true)
                  },
                  style: {
                    width: '100%',
                    minHeight: 360,
                    resize: 'vertical',
                    border: '1px solid ' + C.border,
                    borderRadius: 8,
                    padding: 10,
                    fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace',
                    fontSize: 12,
                    lineHeight: 1.6,
                    background: C.bg,
                    color: C.text,
                  },
                }),
        ]),
        doc ? h('div', { key: 'path', style: { padding: '6px 12px', borderTop: '1px solid ' + C.border, fontSize: 11, color: C.sub } }, doc.relPath) : null,
      ])
    }

    function BindingBar({ requirementId, stage, onBound }) {
      const [binding, setBinding] = useState(null)
      const [picking, setPicking] = useState(false)
      const [candidate, setCandidate] = useState('')
      const [error, setError] = useState('')
      const load = () => {
        api('/requirements/' + requirementId + '/session')
          .then((body) => setBinding(body))
          .catch((err) => setError(err.message))
      }
      useEffect(() => { load() }, [requirementId])
      async function bind(mode, sessionId) {
        setError('')
        try {
          await api('/requirements/' + requirementId + '/session', {
            method: 'POST',
            body: { mode, sessionId },
          })
          setPicking(false)
          setCandidate('')
          load()
          if (onBound) onBound()
        } catch (err) {
          setError(err.message)
        }
      }
      function openInChat() {
        if (!binding || !binding.sessionId) return
        if (host && host.sessions && typeof host.sessions.open === 'function') host.sessions.open(binding.sessionId)
      }
      const bound = Boolean(binding && binding.sessionId)
      return h('div', { style: { borderBottom: '1px solid ' + C.border, padding: '8px 12px', display: 'flex', flexDirection: 'column', gap: 6 } }, [
        h('div', { key: 'row', style: { display: 'flex', alignItems: 'center', gap: 6 } }, [
          h('span', {
            key: 'dot',
            title: bound ? '已绑定会话' : '未绑定会话',
            style: { width: 7, height: 7, borderRadius: '50%', background: bound ? C.ok : C.idle, flexShrink: 0 },
          }),
          h('span', { key: 'id', style: { fontSize: 11, color: C.sub, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
            bound ? binding.sessionId : '未绑定'),
          bound && binding.mode ? h(Chip, { key: 'm', tone: 'idle' }, binding.mode === 'existing' ? '已有会话' : '新建会话') : null,
          h('span', { key: 'sp', style: { flex: 1 } }),
          bound
            ? h(Btn, { key: 'open', small: true, onClick: openInChat }, '在对话中打开')
            : h(Btn, { key: 'new', small: true, onClick: () => bind('new') }, '新建会话'),
          h(Btn, { key: 'pick', small: true, onClick: () => setPicking((v) => !v) }, bound ? '换绑' : '绑定已有'),
        ]),
        picking
          ? h('div', { key: 'pick', style: { display: 'flex', gap: 6 } }, [
              h('input', {
                key: 'i',
                value: candidate,
                placeholder: '粘贴会话 id（会话历史里的 id）',
                onChange: (event) => setCandidate(event.target.value),
                style: { flex: 1, height: T.control.input, fontSize: 12, padding: '0 8px', border: '1px solid ' + C.border2, borderRadius: T.radius.control, background: C.bg, color: C.text },
              }),
              h(Btn, { key: 'b', small: true, disabled: !candidate.trim(), onClick: () => bind('existing', candidate.trim()) }, '绑定'),
            ])
          : null,
        error ? h('div', { key: 'e', style: { color: C.err, fontSize: 11 } }, error) : null,
      ])
    }

    function SessionPane({ requirementId, stage, onActivity, width }) {
      const [session, setSession] = useState(null)
      const [messages, setMessages] = useState([])
      const [usage, setUsage] = useState(null)
      const [draft, setDraft] = useState('')
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState('')
      const listRef = useRef(null)

      useEffect(() => {
        let alive = true
        setSession(null)
        setMessages([])
        setError('')
        api('/session/open', { method: 'POST', body: { requirementId } })
          .then((info) => {
            if (alive) setSession(info)
          })
          .catch((err) => {
            if (alive) setError(err.message)
          })
        return () => {
          alive = false
        }
      }, [requirementId])

      const reload = useCallback(
        async (notify) => {
          if (!session) return
          try {
            const body = await api('/session/messages?sessionId=' + encodeURIComponent(session.sessionId))
            setMessages(body.messages || [])
            setUsage(body.usage || null)
            if (notify && onActivity) onActivity()
          } catch (err) {
            /* polling failures are transient */
          }
        },
        [session, onActivity],
      )

      useEffect(() => {
        reload(false)
      }, [reload])

      useEffect(() => {
        const timer = setInterval(() => {
          reload(true)
        }, 2500)
        return () => clearInterval(timer)
      }, [reload])

      useEffect(() => {
        const node = listRef.current
        if (node) node.scrollTop = node.scrollHeight
      }, [messages.length])

      async function send(value) {
        const text = String(value || draft).trim()
        if (!text || !session) return
        setBusy(true)
        setError('')
        try {
          await api('/session/say', { method: 'POST', body: { requirementId, text, stage } })
          setDraft('')
          setTimeout(() => reload(true), 600)
        } catch (err) {
          setError(err.message)
        } finally {
          setBusy(false)
        }
      }

      const prompts = STAGE_PROMPTS[stage] || []

      return h('section', {
        style: {
          width: width ? clampSplit(width) : SPLIT_DEFAULT,
          minWidth: SPLIT_MIN,
          maxWidth: SPLIT_MAX,
          flexShrink: 0,
          borderRight: '1px solid ' + C.border,
          background: C.layer1,
          display: 'flex',
          flexDirection: 'column',
          minHeight: 0,
          height: '100%',
          overflow: 'hidden',
        },
      }, [
        h('div', { key: 'head', style: { padding: '10px 12px', borderBottom: '1px solid ' + C.border, display: 'flex', alignItems: 'center', gap: 8 } }, [
          h('strong', { key: 't', style: { fontSize: 12 } }, '会话'),
          h('span', { key: 'b', style: { fontSize: 11, color: C.sub } }, '绑定本需求'),
          h('span', { key: 'u', style: { marginLeft: 'auto', fontSize: 11, color: C.sub } },
            usage ? '输入 ' + usage.inputTokens + ' / 输出 ' + usage.outputTokens : ''),
        ]),
        h(BindingBar, { key: 'bind', requirementId, stage, onBound: () => reload(true) }),
        prompts.length
          ? h('div', { key: 'prompts', style: { padding: '8px 12px 0', display: 'flex', gap: 6, flexWrap: 'wrap' } },
              prompts.map((item) => h(Btn, { key: item.label, small: true, disabled: busy || !session, onClick: () => send(item.text) }, item.label)))
          : null,
        h('div', {
          key: 'list',
          ref: listRef,
          style: { flex: 1, minHeight: 0, overflow: 'auto', padding: 12, display: 'flex', flexDirection: 'column', gap: 10 },
        }, [
          messages.length
            ? messages.map((message) => h('div', {
                key: message.id,
                style: {
                  alignSelf: message.role === 'user' ? 'flex-end' : 'flex-start',
                  maxWidth: '92%',
                  background: message.role === 'user' ? C.text : C.layer2,
                  color: message.role === 'user' ? C.onPrimary : C.text,
                  borderRadius: 12,
                  padding: '8px 10px',
                  fontSize: 12,
                  lineHeight: 1.6,
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                },
              }, message.text))
            : h('div', { key: 'empty', style: { color: C.sub, fontSize: 12, lineHeight: 1.7 } },
                error || (session ? '描述你要澄清、分析或生成的内容；也可以点上面的技能引导。' : '正在建立需求会话…')),
        ]),
        error && messages.length ? h('div', { key: 'err', style: { padding: '0 12px 6px', color: C.err, fontSize: 11 } }, error) : null,
        h('div', { key: 'compose', style: { borderTop: '1px solid ' + C.border, padding: 10, display: 'flex', flexDirection: 'column', gap: 8 } }, [
          h('textarea', {
            key: 'input',
            value: draft,
            rows: 3,
            placeholder: '输入指令，例如：按技能生成分析初稿',
            onChange: (event) => setDraft(event.target.value),
            onKeyDown: (event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault()
                send()
              }
            },
            style: {
              width: '100%',
              resize: 'vertical',
              minHeight: 64,
              padding: 8,
              fontSize: 12,
              lineHeight: 1.6,
              borderRadius: 10,
              border: '1px solid ' + C.border2,
              background: C.bg,
              color: C.text,
              boxSizing: 'border-box',
              fontFamily: 'inherit',
            },
          }),
          h('div', { key: 'row', style: { display: 'flex', alignItems: 'center', gap: 8 } }, [
            h('span', { key: 'hint', style: { fontSize: 11, color: C.sub } }, 'Enter 发送 · Shift+Enter 换行'),
            h(Btn, { key: 'send', small: true, busy: busy, disabled: !session || !draft.trim(), onClick: () => send() }, '发送'),
          ]),
        ]),
      ])
    }

    function RequirementWorkspace({ requirementId, role, setRole, onBack, onDossier }) {
      const detail = useApi(requirementId ? '/requirements/' + requirementId : '')
      const projectId = detail.data && detail.data.project ? detail.data.project.id : ''
      const iterations = useApi(projectId ? '/projects/' + projectId + '/iterations' : '')
      const [notice, setNotice] = useState(null)
      const [busy, setBusy] = useState('')
      const [artifactsBusy, setArtifactsBusy] = useState('')
      const [stage, setStage] = useState('')
      const [preview, setPreview] = useState(null)
      const [cost, setCost] = useState(null)
      const [doc, setDoc] = useState(null)
      const [split, setSplit] = useState(loadSplit())
      const [dragging, setDragging] = useState(false)
      const panesRef = useRef(null)
      const splitRef = useRef(split)
      const docOpenRef = useRef(false)

      useEffect(() => {
        splitRef.current = split
        docOpenRef.current = Boolean(doc)
      }, [split, doc])

      // The agent writes through tools, so the right pane has to poll to show
      // "what the conversation just confirmed" without a manual refresh.
      useEffect(() => {
        if (!requirementId) return undefined
        const timer = setInterval(() => {
          if (!dragging) detail.reload()
        }, 8000)
        return () => clearInterval(timer)
      }, [requirementId, dragging])

      useEffect(() => {
        if (!dragging) return undefined
        const move = (event) => {
          const box = panesRef.current ? panesRef.current.getBoundingClientRect() : null
          const left = box ? box.left : 0
          const available = box ? box.width : window.innerWidth
          const max = Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, available - 360))
          setSplit(Math.max(SPLIT_MIN, Math.min(max, Math.round(event.clientX - left))))
        }
        const up = () => {
          setDragging(false)
          storeSplit(splitRef.current)
        }
        document.addEventListener('pointermove', move)
        document.addEventListener('pointerup', up)
        document.body.style.userSelect = 'none'
        document.body.style.cursor = 'col-resize'
        return () => {
          document.removeEventListener('pointermove', move)
          document.removeEventListener('pointerup', up)
          document.body.style.userSelect = ''
          document.body.style.cursor = ''
        }
      }, [dragging])

      useEffect(() => {
        let alive = true
        if (!requirementId) return undefined
        api('/session/cost?requirementId=' + encodeURIComponent(requirementId))
          .then((body) => {
            if (alive) setCost(body)
          })
          .catch(() => {})
        return () => {
          alive = false
        }
      }, [requirementId, busy, detail.data])

      useEffect(() => {
        setActRole(role)
      }, [role])

      useEffect(() => {
        detail.reload()
      }, [requirementId, role])

      useEffect(() => {
        announce = (text, tone) => setNotice({ text, tone: tone || 'ok' })
      }, [])

      const refreshAll = useCallback(() => {
        detail.reload()
      }, [detail])

      async function guard(task, key) {
        setBusy(key)
        try {
          await task()
        } catch (error) {
          setNotice({ text: error.message, tone: 'error' })
        } finally {
          setBusy('')
        }
      }

      async function applyAction(action, payload, summary) {
        await guard(async () => {
          await api('/requirements/' + requirementId + '/actions', {
            method: 'POST',
            body: { action, payload, summary },
          })
          detail.reload()
          setNotice({ text: '已写入：' + action, tone: 'ok' })
        }, action)
      }

      const data = detail.data
      const requirement = data ? data.requirement : null
      const gapLabels = data ? data.gapLabels || [] : []
      const transitions = data ? data.transitions || [] : []
      const stageKey = stage || stageFromStatus(requirement && requirement.status)
      const latestAnalysis = data && data.versions && data.versions.length ? data.versions[0].analysis : null
      const flowcharts = data ? data.flowcharts || [] : []
      const prototypes = data ? data.prototypes || [] : []
      const suggestions = data ? data.suggestions || [] : []
      const pendingClarify = data ? data.pendingClarify || null : null

      async function openPreview(url, label) {
        setBusy('preview')
        try {
          const response = await fetch(API + url, {
            credentials: 'include',
            cache: 'no-store',
            headers: { 'x-pmdesk-role': actRole },
          })
          if (!response.ok) throw new Error('预览失败：' + response.status)
          const html = await response.text()
          setPreview({ label, html })
        } catch (error) {
          setNotice({ text: error.message, tone: 'error' })
        } finally {
          setBusy('')
        }
      }

      function analysisStage() {
        if (!latestAnalysis) return h(Empty, { text: '还没有分析版本。在左侧对话里说“生成分析初稿”，确认提案后这里会展示分析内容。' })
        const lines = []
        if (latestAnalysis.description) lines.push(h('div', { key: 'd', style: { whiteSpace: 'pre-wrap' } }, latestAnalysis.description))
        const functions = Array.isArray(latestAnalysis.functions) ? latestAnalysis.functions : []
        const rules = Array.isArray(latestAnalysis.rules) ? latestAnalysis.rules : []
        const support = Array.isArray(latestAnalysis.supportFunctions) ? latestAnalysis.supportFunctions : []
        const apps = Array.isArray(latestAnalysis.applications) ? latestAnalysis.applications : []
        lines.push(h(Section, { key: 'fn', title: '功能设计说明（' + functions.length + '）' }, [
          functions.length
            ? h('ul', { key: 'l', style: { margin: 0, paddingLeft: 18 } },
                functions.map((fn, index) => h('li', { key: index }, typeof fn === 'string' ? fn : fn.name || JSON.stringify(fn))))
            : h(Empty, { key: 'e', text: '暂无功能点' }),
        ]))
        lines.push(h(Section, { key: 'rl', title: '业务规则说明（' + rules.length + '）' }, [
          rules.length
            ? h('ul', { key: 'l', style: { margin: 0, paddingLeft: 18 } },
                rules.map((rule, index) => h('li', { key: index }, typeof rule === 'string' ? rule : rule.name || rule.rule || JSON.stringify(rule))))
            : h(Empty, { key: 'e', text: '暂无业务规则' }),
        ]))
        lines.push(h(Section, { key: 'sp', title: '支撑功能 / 集成 / 关联应用' }, [
          h('div', { key: 'x', style: { display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12 } }, [
            h('div', { key: 'sup' }, '支撑功能：' + (support.length ? support.join('、') : '—')),
            h('div', { key: 'int' }, '集成说明：' + (latestAnalysis.integration || '—')),
            h('div', { key: 'app' }, '关联应用：' + (apps.length ? apps.join('、') : (requirement.involved_apps || []).map((item) => item.name).join('、') || '—')),
            h('div', { key: 'acc' }, '验收口径：' + (latestAnalysis.acceptance || '—')),
          ]),
        ]))
        return h('div', { key: 'analysis', style: { display: 'flex', flexDirection: 'column' } }, lines)
      }

      function designStage() {
        const list = prototypes.length ? prototypes[0].pages || [] : []
        return h('div', { key: 'design', style: { display: 'flex', flexDirection: 'column' } }, [
          h(Section, { key: 'flow', title: '流程图（' + flowcharts.length + '）' }, [
            flowcharts.length
              ? h('div', { key: 'l', style: { display: 'flex', flexDirection: 'column', gap: 6 } },
                  flowcharts.map((item) => h('div', { key: item.id, style: { display: 'flex', gap: 8, alignItems: 'center' } }, [
                    h('span', { key: 't', style: { fontSize: 12 } }, item.renderer + ' · 分析版本 V' + item.analysisVersion),
                    h(Btn, { key: 'v', small: true, busy: busy === 'preview', onClick: () => openPreview('/flowcharts/' + item.id + '/html', '流程图 ' + item.id) }, '预览'),
                  ])))
              : h(Empty, { key: 'e', text: '还没有流程图。分析版本生成后可由 prd-visuals 技能产出。' }),
          ]),
          h(Section, { key: 'pages', title: '界面原型（' + (prototypes[0] ? 'V' + prototypes[0].version + ' · ' + prototypes[0].status : '未生成') + '）' }, [
            list.length
              ? h('div', { key: 'l', style: { display: 'flex', flexDirection: 'column', gap: 6 } },
                  list.map((page, index) => h('div', { key: index, style: { display: 'flex', gap: 8, alignItems: 'center' } }, [
                    h('span', { key: 'n', style: { fontSize: 12 } }, page.name || '第 ' + (index + 1) + ' 页'),
                    h('span', { key: 'c', style: { fontSize: 11, color: C.sub } }, '功能 ' + ((page.functions || []).length) + ''),
                    h(Btn, {
                      key: 'v',
                      small: true,
                      busy: busy === 'preview',
                      onClick: () => openPreview('/prototypes/' + prototypes[0].id + '/html?page=' + index, (page.name || '原型') + ' 预览'),
                    }, '预览'),
                  ])))
              : h(Empty, { key: 'e', text: '还没有原型页面。在左侧说“生成原型”，确认提案后会出现在这里。' }),
          ]),
        ])
      }

      function reviewStage() {
        return h('div', { key: 'review', style: { display: 'flex', flexDirection: 'column' } }, [
          h(Section, { key: 'sg', title: '评审问题（' + suggestions.length + '）' }, [
            suggestions.length
              ? h('div', { key: 'l', style: { display: 'flex', flexDirection: 'column', gap: 8 } },
                  suggestions.map((item) => h('div', { key: item.id, style: { border: '1px solid ' + C.border, borderRadius: 10, padding: 10 } }, [
                    h('div', { key: 'h', style: { display: 'flex', gap: 8, alignItems: 'center' } }, [
                      h('strong', { key: 't', style: { fontSize: 12 } }, item.title),
                      h(Chip, { key: 's', tone: item.status === '已消除' ? C.ok : C.warn }, item.status),
                    ]),
                    item.detail ? h('div', { key: 'd', style: { fontSize: 12, color: C.sub, marginTop: 4 } }, item.detail) : null,
                    h('div', { key: 'i', style: { fontSize: 11, color: C.sub, marginTop: 6 } },
                      item.impact && item.impact.length
                        ? '可能影响：' + item.impact.map((one) => (one.kind === 'function' ? '功能·' : '规则·') + one.label).join('；')
                        : '可能影响：暂未匹配到功能或规则'),
                  ])))
              : h(Empty, { key: 'e', text: '还没有评审问题。发起评审后，批注会转成改进建议出现在这里。' }),
          ]),
        ])
      }

      const stageBody =
        stageKey === 'clarify'
          ? null
          : stageKey === 'analysis'
            ? analysisStage()
            : stageKey === 'design'
              ? designStage()
              : reviewStage()

      return h(
        'div',
        {
          key: 'root',
          style: {
            height: '100%',
            minHeight: 0,
            minWidth: 0,
            boxSizing: 'border-box',
            overflow: 'hidden',
            display: 'flex',
            flexDirection: 'column',
            background: 'transparent',
            color: C.text,
            fontSize: 13,
          },
        },
        [
          h(
            'div',
            { key: 'right', style: { minWidth: 0, flex: 1, minHeight: 0, height: '100%', display: 'flex', flexDirection: 'column', overflow: 'hidden' } },
            [
              notice ? h(Notice, { key: 'notice', text: notice.text, tone: notice.tone, onClose: () => setNotice(null) }) : null,
              !requirementId
                ? h('div', { key: 'empty', style: { color: C.sub } }, '从左侧选择一个需求，或先登记一条。')
                : detail.error
                  ? h(Notice, { key: 'err', text: detail.error, tone: 'error' })
                  : !requirement
                    ? h('div', { key: 'loading', style: { color: C.sub } }, '加载中…')
                    : h('div', { key: 'shell', style: { display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, height: '100%', overflow: 'hidden' } }, [
                        h('header', { key: 'head', style: { padding: '12px 16px', borderBottom: '1px solid ' + C.border, background: C.layer1, display: 'flex', flexDirection: 'column', gap: 8, flexShrink: 0 } }, [
                          h('div', { key: 'r1', style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } }, [
                            onBack ? h(Btn, { key: 'back', small: true, onClick: onBack }, '← 返回') : null,
                            onDossier ? h(Btn, { key: 'dossier', small: true, onClick: onDossier }, '需求详情') : null,
                            h(StatusMenu, {
                              key: 'status',
                              transitions,
                              busy,
                              onPick: (transition) => applyAction('advance_status', { to: transition.to }, '推进到 ' + transition.to),
                            }),
                            h(Btn, { key: 'refresh', small: true, onClick: refreshAll }, '刷新 ⟳'),
                            h('span', {
                              key: 'cost',
                              title: cost ? '输入 ' + cost.inputTokens + ' / 输出 ' + cost.outputTokens + ' tokens' : '',
                              style: { marginLeft: 'auto', fontSize: 11, color: C.sub },
                            }, cost ? (cost.priced ? '本次花费 ¥' + Number(cost.cost || 0).toFixed(4) : cost.tokens + ' tokens') : '花费 —'),
                          ]),
                          h('div', { key: 'r2', style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } }, [
                            h('code', { key: 'code', style: { fontSize: 12, color: C.sub } }, requirement.code || '未编号'),
                            h(Chip, { key: 'status', tone: statusTone(requirement.status) }, requirement.status),
                            requirement.stall_since ? h(Chip, { key: 'stall', tone: C.warn }, '停滞') : null,
                            h('strong', { key: 'title', style: { fontSize: 15 } }, requirement.title),
                          ]),
                          h('div', { key: 'r3', style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' } }, [
                            h(SegmentedTabs, {
                              items: WORK_STAGES,
                              value: stageKey,
                              onChange: (next) => {
                                setStage(next)
                                setPreview(null)
                              },
                            }),
                            stageHint(requirement.status, stageKey)
                              ? h(Chip, { tone: C.warn }, stageHint(requirement.status, stageKey))
                              : h(Chip, { tone: C.ok }, '当前环节'),
                            requirement.status === '需求调研中'
                              ? h(ConfirmPoolButton, {
                                  key: 'confirm',
                                  busy: busy === 'confirm_requirement',
                                  onConfirm: () => applyAction('confirm_requirement', {}, '确认入池并分配编号'),
                                })
                              : null,
                          ]),
                        ]),
                        h('div', { key: 'panes', ref: panesRef, style: { display: 'flex', flex: 1, minHeight: 0, overflow: 'hidden' } }, [
                          h(SessionPane, {
                            key: 'sess',
                            requirementId,
                            stage: stageKey,
                            width: split,
                            onActivity: () => {
                              detail.reload()
                            },
                          }),
                          h(Splitter, {
                            key: 'split',
                            onStart: () => setDragging(true),
                            onReset: () => {
                              setSplit(SPLIT_DEFAULT)
                              storeSplit(SPLIT_DEFAULT)
                            },
                            onStep: (delta) => {
                              setSplit((current) => {
                                const next = clampSplit(current + delta)
                                storeSplit(next)
                                return next
                              })
                            },
                          }),
                          h('main', { key: 'out', style: { flex: 1, minWidth: 0, overflowY: 'auto', overflowX: 'hidden', padding: 16, display: 'flex', flexDirection: 'column', gap: 16 } }, [
                            doc
                              ? h(DocPanel, {
                                  key: 'doc',
                                  outputId: doc.id,
                                  sessionId: (data && data.sessionId) || '',
                                  onClose: () => setDoc(null),
                                  onError: (message) => setNotice({ text: message, tone: 'error' }),
                                  onSaved: () => {
                                    detail.reload()
                                    setNotice({ text: '产物文件已保存', tone: 'ok' })
                                  },
                                })
                              : null,
                            preview
                              ? h('section', { key: 'preview', style: { border: '1px solid ' + C.border, borderRadius: 12, overflow: 'hidden', background: '#ffffff', flexShrink: 0 } }, [
                                  h('div', { key: 'ph', style: { display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', borderBottom: '1px solid ' + C.border, background: C.layer1 } }, [
                                    h('strong', { key: 't', style: { fontSize: 12, color: C.text } }, preview.label),
                                    h('span', { key: 'h', style: { fontSize: 11, color: C.sub } }, '最新产物预览'),
                                    h(Btn, { key: 'x', small: true, onClick: () => setPreview(null) }, '关闭'),
                                  ]),
                                  h('div', {
                                    key: 'html',
                                    style: { maxHeight: '58vh', overflow: 'auto', padding: 12, color: '#111', background: '#ffffff' },
                                    dangerouslySetInnerHTML: { __html: preview.html },
                                  }),
                                ])
                              : null,
                        stageKey !== 'clarify' ? stageBody : null,
                        h('div', { key: 'clarify-only', style: { display: stageKey === 'clarify' ? 'block' : 'none' } }, [
                        h(Section, { key: 'gaps', title: '澄清缺口' }, [
                          gapLabels.length
                            ? h('div', { key: 'chips', style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
                                gapLabels.map((item) => h(Chip, { key: item, tone: C.warn }, item)))
                            : h('div', {
                                key: 'ok',
                                style: { color: pendingClarify && (pendingClarify.fields || []).length ? C.warn : C.ok, fontSize: 12 },
                              }, pendingClarify && (pendingClarify.fields || []).length
                                ? '澄清清单已齐全，但会话里还有未确认的修改；先回复「确认」，再入池。'
                                : '澄清清单已齐全，可以确认入池。'),
                        ]),
                        h(Section, { key: 'clarify', title: '澄清信息（会话确认后写入）' }, [
                          h(ClarifyForm, {
                            key: 'form',
                            requirement,
                            pending: pendingClarify,
                            onDone: () => {
                              detail.reload()
                            },
                            onError: (message) => setNotice({ text: message, tone: 'error' }),
                          }),
                        ]),
                        h(Section, { key: 'status', title: '状态推进' }, [
                          h('div', { key: 'rows', style: { display: 'flex', flexDirection: 'column', gap: 6 } },
                            transitions.map((transition) =>
                              h('div', {
                                key: transition.to,
                                style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' },
                              }, [
                                h(Btn, {
                                  key: 'go',
                                  disabled: !transition.allowed,
                                  busy: busy === 'advance_status',
                                  onClick: () => applyAction('advance_status', { to: transition.to }, '推进到 ' + transition.to),
                                }, '→ ' + transition.label),
                                transition.issues.length
                                  ? h('span', { key: 'iss', style: { fontSize: 11, color: C.warn } }, transition.issues.join('；'))
                                  : h('span', { key: 'ok', style: { fontSize: 11, color: C.ok } }, '门禁通过'),
                              ]),
                            ),
                          ),
                          requirement.status === '需求调研中'
                            ? h('div', { key: 'confirm', style: { marginTop: 8 } }, [
                                h(ConfirmPoolButton, {
                                  key: 'c',
                                  busy: busy === 'confirm_requirement',
                                  onConfirm: () => applyAction('confirm_requirement', {}, '确认入池并分配编号'),
                                }),
                              ])
                            : null,
                        ]),
                        ]),
                        stageKey === 'clarify'
                          ? null
                          : h(Section, { key: 'stage-actions', title: '阶段动作（分析 / 原型 / 说明书 / 评审 / 变更 / 排期）' }, [
                              h(StageActions, {
                                key: 'sa',
                                iterations: iterations.data ? iterations.data.iterations || [] : [],
                                busy,
                                onRun: (action, payload) => applyAction(action, payload, ACTION_LABELS[action] || action),
                                onError: (message) => setNotice({ text: message, tone: 'error' }),
                              }),
                            ]),
                        h(Section, { key: 'stage-progress', title: '产物与进展' }, [
                          h(StageProgress, { key: 'sp', detail: data }),
                        ]),
                        h(Section, { key: 'outputs', title: '产物文件（DSH 侧栏预览）' }, [
                          h(OutputsCard, {
                            key: 'out',
                            detail: data,
                            onOpen: (item) => setDoc({ id: item.id, label: item.label }),
                            onError: (message) => setNotice({ text: message, tone: 'error' }),
                          }),
                        ]),
                        h(Section, { key: 'artifacts', title: '操作（优先级 / 说明书 / 评审 / 变更）' }, [
                          h(Artifacts, {
                            key: 'art',
                            detail: data,
                            projectId,
                            busy: artifactsBusy,
                            onRefresh: () => {
                              setArtifactsBusy('')
                              detail.reload()
                            },
                            onError: (message) => setNotice({ text: message, tone: 'error' }),
                          }),
                        ]),
                        h(Section, { key: 'proposals', title: '提案' }, [
                          h(Proposals, {
                            key: 'p',
                            proposals: data.proposals || [],
                            busyId: busy,
                            onApply: (id) =>
                              guard(async () => {
                                await api('/proposals/' + id + '/apply', { method: 'POST', body: {} })
                                detail.reload()
                                setNotice({ text: '提案已确认写入。', tone: 'ok' })
                              }, id),
                            onDiscard: (id) =>
                              guard(async () => {
                                await api('/proposals/' + id + '/discard', { method: 'POST', body: {} })
                                detail.reload()
                                setNotice({ text: '提案已放弃，未产生变更。', tone: 'ok' })
                              }, id),
                          }),
                        ]),
                        h(Section, { key: 'events', title: '事件时间线（只追加）' }, [
                          h('div', { key: 'list', style: { display: 'flex', flexDirection: 'column', gap: 4 } },
                            (data.events || []).map((event) =>
                              h('div', { key: event.id, style: { fontSize: 12, display: 'flex', gap: 8 } }, [
                                h('span', { key: 't', style: { color: C.sub, minWidth: 130 } }, fmt(event.at)),
                                h(Chip, { key: 'ty', tone: C.idle }, event.type),
                                h('span', { key: 'm', style: { flex: 1 } }, event.message || ''),
                              ]),
                            ),
                          ),
                        ]),
                          ]),
                        ]),
                      ]),
            ],
          ),
        ],
      )
    }

    // Sidebar panel: a requirement navigator, not a standalone workbench page.
    function Navigator() {
      const projects = useApi('/projects')
      const [projectId, setProjectId] = useState('')
      const [notice, setNotice] = useState(null)
      const [busy, setBusy] = useState('')
      const [draft, setDraft] = useState({ title: '', sourceText: '' })

      useEffect(() => {
        if (!projectId && projects.data && projects.data.projects && projects.data.projects.length) {
          setProjectId(projects.data.projects[0].id)
        }
      }, [projects.data, projectId])

      const project = useApi(projectId ? '/projects/' + projectId : '')

      async function openSession(requirementId) {
        setBusy(requirementId)
        try {
          const body = await api('/session/open', { method: 'POST', body: { requirementId } })
          if (host && host.sessions && typeof host.sessions.open === 'function') host.sessions.open(body.sessionId)
          setNotice({
            text: '已打开需求会话；在会话顶部切到 “Pmdesk” 视图继续。',
            tone: 'ok',
          })
        } catch (error) {
          setNotice({ text: error.message, tone: 'error' })
        } finally {
          setBusy('')
        }
      }

      async function createRequirement() {
        if (!draft.title.trim()) {
          setNotice({ text: '标题不能为空', tone: 'error' })
          return
        }
        setBusy('create')
        try {
          const body = await api('/projects/' + projectId + '/requirements', {
            method: 'POST',
            body: { title: draft.title.trim(), sourceText: draft.sourceText },
          })
          setDraft({ title: '', sourceText: '' })
          project.reload()
          await openSession(body.requirement.id)
        } catch (error) {
          setNotice({ text: error.message, tone: 'error' })
        } finally {
          setBusy('')
        }
      }

      const rows = project.data ? project.data.requirements || [] : []

      return h(
        'div',
        {
          style: {
            height: '100%',
            minHeight: 0,
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
            padding: 12,
            background: C.layer1,
            color: C.text,
            fontSize: 13,
            overflow: 'auto',
          },
        },
        [
          h('div', { key: 'brand', style: { display: 'flex', alignItems: 'center', gap: 8 } }, [
            h('strong', { key: 't', style: { fontSize: 14 } }, 'Pmdesk'),
            h('span', { key: 's', style: { fontSize: 11, color: C.sub } }, '需求导航'),
          ]),
          h(
            'div',
            { key: 'hint', style: { fontSize: 11, color: C.sub, lineHeight: 1.5 } },
            '选中需求会打开它的需求会话；工作台（澄清 / 分析 / 原型 / 评审 / 变更 / 排期）在会话顶部的 “Pmdesk” 视图里。',
          ),
          notice ? h(Notice, { key: 'notice', text: notice.text, tone: notice.tone, onClose: () => setNotice(null) }) : null,
          projects.error ? h(Notice, { key: 'perr', text: projects.error, tone: 'error' }) : null,
          h('label', { key: 'proj' }, [
            h('span', { key: 'l', style: label }, '项目'),
            h(
              'select',
              {
                key: 'v',
                value: projectId,
                onChange: (event) => setProjectId(event.target.value),
                style: {
                  width: '100%',
                  fontSize: 12,
                  padding: 6,
                  borderRadius: 6,
                  border: '1px solid ' + C.border2,
                  background: C.bg,
                  color: C.text,
                },
              },
              (projects.data ? projects.data.projects || [] : []).map((item) =>
                h('option', { key: item.id, value: item.id }, item.name + ' · ' + item.code),
              ),
            ),
          ]),
          h('div', { key: 'list' }, [
            h('div', { key: 'h', style: { marginBottom: 6 } }, [
              h('span', { key: 't', style: label }, '需求（' + rows.length + '）'),
            ]),
            h(RequirementList, {
              key: 'l',
              requirements: rows,
              activeId: busy,
              onPick: openSession,
            }),
          ]),
          h('div', { key: 'new', style: Object.assign({}, card, { padding: 10 }) }, [
            h('div', { key: 't', style: label }, '登记新需求'),
            h('input', {
              key: 'title',
              placeholder: '一句话标题',
              value: draft.title,
              onChange: (event) => setDraft((prev) => ({ ...prev, title: event.target.value })),
              style: {
                width: '100%',
                boxSizing: 'border-box',
                fontSize: 12,
                padding: 6,
                marginBottom: 6,
                borderRadius: 6,
                border: '1px solid ' + C.border2,
                background: C.bg,
                color: C.text,
              },
            }),
            h('textarea', {
              key: 'src',
              rows: 3,
              placeholder: '原始材料（可选）',
              value: draft.sourceText,
              onChange: (event) => setDraft((prev) => ({ ...prev, sourceText: event.target.value })),
              style: {
                width: '100%',
                boxSizing: 'border-box',
                fontSize: 12,
                padding: 6,
                marginBottom: 6,
                borderRadius: 6,
                border: '1px solid ' + C.border2,
                background: C.bg,
                color: C.text,
              },
            }),
            h('div', { key: 'b', style: { textAlign: 'right' } }, [
              h(Btn, { key: 'c', tone: 'primary', busy: busy === 'create', onClick: createRequirement }, '登记并打开'),
            ]),
          ]),
        ],
      )
    }

    // ── Workbench shell ────────────────────────────────────────────────────
    const inputCss = { fontSize: 12, padding: '5px 7px', borderRadius: 6, border: '1px solid ' + C.border2, background: C.bg, color: C.text }
    const rowCss = { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }
    const SECTIONS = [
      ['overview', '概览'],
      ['projects', '项目'],
      ['requirements', '需求'],
      ['iterations', '迭代'],
      ['deliverables', '交付物'],
      ['skills', '技能'],
    ]

    function readLocal(key, fallback) {
      try {
        const raw = window.localStorage.getItem(key)
        return raw === null ? fallback : JSON.parse(raw)
      } catch {
        return fallback
      }
    }

    function writeLocal(key, value) {
      try {
        window.localStorage.setItem(key, JSON.stringify(value))
      } catch {
        /* storage disabled */
      }
    }

    function useLocal(key, fallback) {
      const [value, setValue] = useState(() => readLocal(key, fallback))
      const update = useCallback((next) => {
        setValue((prev) => {
          const resolved = typeof next === 'function' ? next(prev) : next
          writeLocal(key, resolved)
          return resolved
        })
      }, [key])
      return [value, update]
    }

    function Field({ label: text, children }) {
      return h('label', { style: { display: 'block', marginBottom: 8 } }, [
        h('span', { key: 'l', style: label }, text),
        children,
      ])
    }

    function Modal({ title, children, onClose, footer, wide }) {
      useEffect(() => {
        function onKey(event) {
          if (event.key === 'Escape') onClose()
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
      }, [onClose])
      return h('div', {
        style: {
          position: 'fixed', inset: 0, zIndex: 60, background: 'rgba(0,0,0,0.38)',
          display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16,
        },
        onMouseDown: (event) => { if (event.target === event.currentTarget) onClose() },
      }, h('div', {
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': title,
        style: Object.assign({}, card, {
          width: wide ? 720 : 480, maxWidth: '100%', maxHeight: '86vh', overflow: 'auto',
          padding: 16, background: C.layer1, boxShadow: '0 12px 40px rgba(0,0,0,0.28)',
        }),
      }, [
        h('div', { key: 'h', style: Object.assign({}, rowCss, { justifyContent: 'space-between', marginBottom: 10 }) }, [
          h('strong', { key: 't', style: { fontSize: 14 } }, title),
          h(Btn, { key: 'x', onClick: onClose }, '关闭'),
        ]),
        h('div', { key: 'b' }, children),
        footer ? h('div', { key: 'f', style: Object.assign({}, rowCss, { justifyContent: 'flex-end', marginTop: 12 }) }, footer) : null,
      ]))
    }

    async function downloadFile(url, fileName) {
      const response = await fetch(API + url, {
        credentials: 'include', cache: 'no-store', headers: { 'x-pmdesk-role': actRole },
      })
      if (!response.ok) throw new Error('下载失败：HTTP ' + response.status)
      const blob = await response.blob()
      const href = window.URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = href
      anchor.download = fileName || 'download'
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      window.URL.revokeObjectURL(href)
    }

    function openInTab(url) {
      window.open(API + url, '_blank', 'noopener')
    }

    function Empty({ text }) {
      return h('div', { style: { color: C.sub, fontSize: 12, padding: '12px 0' } }, text)
    }

    function Spinner({ text }) {
      return h('div', { style: { color: C.sub, fontSize: 12 } }, text || '加载中…')
    }

    function StatCard({ title, value, tone }) {
      return h('div', { style: Object.assign({}, card, { padding: 10 }) }, [
        h('div', { key: 't', style: label }, title),
        h('strong', { key: 'v', style: { fontSize: 18, color: tone || C.text } }, String(value)),
      ])
    }

    // Four-step project wizard. Drafts survive reloads in localStorage.
    function ProjectWizard({ onClose, onCreated }) {
      const [draft, setDraft] = useLocal('pmdesk.projectDraft', {
        name: '', code: '', type: 'product', description: '', ownerOrg: '', ownerName: '',
        enterprise: '', apps: '', departments: '', branch: '', dod: '', goals: '',
      })
      const [step, setStep] = useState(0)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState('')
      const set = (key) => (event) => setDraft((prev) => ({ ...prev, [key]: event.target.value }))
      const steps = ['基本信息', '组织人员', '系统范围', '交付约定']

      async function pickWorkspace() {
        const picker = host && (host.uiWorkspace || (host.get && host.get('uiWorkspace')))
        if (!picker || typeof picker.pickDirectory !== 'function') {
          setError('当前宿主不提供目录选择，请直接粘贴绝对路径')
          return
        }
        try {
          const picked = await picker.pickDirectory()
          if (picked) setDraft((prev) => ({ ...prev, workspacePath: picked }))
        } catch (err) {
          setError(err.message || '选择目录失败')
        }
      }

      async function submit() {
        setError('')
        if (!draft.name.trim()) { setError('项目名称不能为空'); setStep(0); return }
        setBusy(true)
        try {
          const body = await api('/projects', {
            method: 'POST',
            body: {
              name: draft.name.trim(),
              code: draft.code.trim() || undefined,
              type: draft.type,
              description: draft.description,
              goals: draft.goals.split('\n').map((item) => item.trim()).filter(Boolean),
              ownerOrg: draft.ownerOrg,
              systemScope: { enterprise: draft.enterprise, apps: draft.apps.split(',').map((item) => item.trim()).filter(Boolean) },
              enterpriseScope: { departments: draft.departments.split(',').map((item) => item.trim()).filter(Boolean) },
              conventions: { branch: draft.branch, definitionOfDone: draft.dod },
              workspacePath: (draft.workspacePath || '').trim() || undefined,
            },
          })
          setDraft({ name: '', code: '', type: 'product', description: '', ownerOrg: '', ownerName: '', enterprise: '', apps: '', departments: '', branch: '', dod: '', goals: '' })
          onCreated(body.project)
        } catch (err) {
          setError(err.message)
        } finally {
          setBusy(false)
        }
      }

      return h(Modal, {
        title: '新建项目 · ' + (step + 1) + '/4 ' + steps[step],
        onClose,
        wide: true,
        footer: [
          step > 0 ? h(Btn, { key: 'p', onClick: () => setStep(step - 1) }, '上一步') : null,
          step < 3
            ? h(Btn, { key: 'n', tone: 'primary', onClick: () => setStep(step + 1) }, '下一步')
            : h(Btn, { key: 's', tone: 'primary', busy, onClick: submit }, '创建项目'),
        ].filter(Boolean),
      }, [
        error ? h(Notice, { key: 'e', text: error, tone: 'error' }) : null,
        step === 0 ? h('div', { key: 's0' }, [
          h(Field, { key: 'n', label: '项目名称 *' }, h('input', { value: draft.name, onChange: set('name'), style: Object.assign({ width: '100%' }, inputCss) })),
          h(Field, { key: 'c', label: '项目编号（留空自动分配 PRJ-xxx）' }, h('input', { value: draft.code, onChange: set('code'), placeholder: 'PRJ-001', style: Object.assign({ width: '100%' }, inputCss) })),
          h(Field, { key: 't', label: '项目类型' }, h('select', { value: draft.type, onChange: set('type'), style: Object.assign({ width: '100%' }, inputCss) },
            [['product', '产品项目'], ['platform', '平台项目'], ['internal', '内部工具'], ['other', '其他']].map(([value, text]) => h('option', { key: value, value }, text)))),
          h(Field, { key: 'd', label: '一句话描述' }, h('textarea', { rows: 2, value: draft.description, onChange: set('description'), style: Object.assign({ width: '100%' }, inputCss) })),
          h(Field, { key: 'g', label: '项目目标（每行一条）' }, h('textarea', { rows: 3, value: draft.goals, onChange: set('goals'), style: Object.assign({ width: '100%' }, inputCss) })),
        ]) : null,
        step === 1 ? h('div', { key: 's1' }, [
          h(Field, { key: 'o', label: '所属组织' }, h('input', { value: draft.ownerOrg, onChange: set('ownerOrg'), style: Object.assign({ width: '100%' }, inputCss) })),
          h(Field, { key: 'n', label: '负责人（记录展示）' }, h('input', { value: draft.ownerName, onChange: set('ownerName'), style: Object.assign({ width: '100%' }, inputCss) })),
          h('div', { style: { fontSize: 11, color: C.sub } }, '当前为单用户本地模式，成员与角色仅记录展示；权限由顶部身份切换模拟。'),
        ]) : null,
        step === 2 ? h('div', { key: 's2' }, [
          h(Field, { key: 'e', label: '企业范围' }, h('input', { value: draft.enterprise, onChange: set('enterprise'), style: Object.assign({ width: '100%' }, inputCss) })),
          h(Field, { key: 'a', label: '涉及应用（逗号分隔）' }, h('input', { value: draft.apps, onChange: set('apps'), style: Object.assign({ width: '100%' }, inputCss) })),
          h(Field, { key: 'd', label: '涉及部门（逗号分隔）' }, h('input', { value: draft.departments, onChange: set('departments'), style: Object.assign({ width: '100%' }, inputCss) })),
          h(Field, { key: 'w', label: '工作区（留空则用默认目录）' }, h('div', { style: { display: 'flex', gap: 6 } }, [
            h('input', {
              key: 'i',
              value: draft.workspacePath || '',
              placeholder: '选择或粘贴一个绝对路径',
              onChange: set('workspacePath'),
              style: Object.assign({ flex: 1 }, inputCss),
            }),
            h(Btn, { key: 'p', small: true, onClick: pickWorkspace }, '选择目录'),
          ])),
        ]) : null,
        step === 3 ? h('div', { key: 's3' }, [
          h(Field, { key: 'b', label: '分支约定' }, h('input', { value: draft.branch, onChange: set('branch'), placeholder: 'feature/*', style: Object.assign({ width: '100%' }, inputCss) })),
          h(Field, { key: 'd', label: '完成定义（DoD）' }, h('textarea', { rows: 3, value: draft.dod, onChange: set('dod'), style: Object.assign({ width: '100%' }, inputCss) })),
          h('div', { key: 'hint', style: { fontSize: 11, color: C.sub } }, '创建后自动分配项目编号、建立项目工作区并物化默认技能。'),
        ]) : null,
      ])
    }

    function ProjectsPanel({ projectId, onPick, onRefresh }) {
      const projects = useApi('/projects?includeArchived=1')
      const [keyword, setKeyword] = useState('')
      const [showArchived, setShowArchived] = useState(true)
      const [wizard, setWizard] = useState(false)
      const [error, setError] = useState('')
      const [busy, setBusy] = useState('')
      useEffect(() => {
        announce = (text, tone) => setError(tone === 'error' ? text : '')
      }, [])
      const rows = (projects.data ? projects.data.projects || [] : [])
        .filter((item) => showArchived || item.status !== 'archived')
        .filter((item) => !keyword || item.name.includes(keyword) || (item.code || '').includes(keyword.toUpperCase()))
      async function mutate(key, task) {
        setBusy(key)
        setError('')
        try {
          await task()
          projects.reload()
          onRefresh()
        } catch (err) {
          setError(err.message)
        } finally {
          setBusy('')
        }
      }
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12 } }, [
        h('div', { key: 'bar', style: rowCss }, [
          h('input', { key: 'k', placeholder: '搜索项目名称/编号', value: keyword, onChange: (e) => setKeyword(e.target.value), style: inputCss }),
          h('label', { key: 'a', style: { fontSize: 12, color: C.sub, display: 'flex', gap: 4, alignItems: 'center' } }, [
            h('input', { type: 'checkbox', checked: showArchived, onChange: (e) => setShowArchived(e.target.checked) }),
            '显示归档',
          ]),
          h(Btn, { key: 'n', tone: 'primary', onClick: () => setWizard(true) }, '新建项目'),
        ]),
        error ? h(Notice, { key: 'e', text: error, tone: 'error' }) : null,
        !projects.data ? h(Spinner, { key: 'l' }) : rows.length === 0
          ? h(Empty, { key: 'empty', text: '没有匹配的项目，先新建一个。' })
          : h('div', { key: 'grid', style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: 10 } },
              rows.map((item) => h('div', {
                key: item.id,
                style: Object.assign({}, card, {
                  padding: 12, borderColor: item.id === projectId ? C.brand : C.border,
                  opacity: item.status === 'archived' ? 0.72 : 1,
                }),
              }, [
                h('div', { key: 'h', style: Object.assign({}, rowCss, { justifyContent: 'space-between' }) }, [
                  h('strong', { key: 'n', style: { fontSize: 13 } }, item.name),
                  h(Chip, { key: 's', tone: item.status === 'archived' ? C.idle : C.ok }, item.status === 'archived' ? '已归档' : '进行中'),
                ]),
                h('div', { key: 'c', style: { fontSize: 11, color: C.sub, marginTop: 4 } },
                  (item.code || '') + ' · 需求 ' + (item.counts ? item.counts.requirements : 0) + ' · 待澄清 ' + (item.counts ? item.counts.pendingClarification : 0) + ' · 迭代 ' + (item.counts ? item.counts.iterations : 0)),
                h('div', { key: 'd', style: { fontSize: 12, color: C.sub, marginTop: 6, minHeight: 30 } }, item.description || '（无描述）'),
                h('div', { key: 'ops', style: Object.assign({}, rowCss, { marginTop: 8 }) }, [
                  h(Btn, { key: 'o', tone: 'primary', onClick: () => onPick(item.id) }, '打开'),
                  item.status === 'archived'
                    ? h(Btn, { key: 'r', busy: busy === 'r-' + item.id, onClick: () => mutate('r-' + item.id, () => api('/projects/' + item.id + '/restore', { method: 'POST', body: {} })) }, '恢复')
                    : h(Btn, { key: 'a', busy: busy === 'a-' + item.id, onClick: () => mutate('a-' + item.id, () => api('/projects/' + item.id + '/archive', { method: 'POST', body: {} })) }, '归档'),
                ]),
              ]))),
        wizard ? h(ProjectWizard, {
          key: 'wiz',
          onClose: () => setWizard(false),
          onCreated: (project) => {
            setWizard(false)
            projects.reload()
            onRefresh()
            onPick(project.id)
          },
        }) : null,
      ])
    }

    const PAGE_SIZE = 10

    /** Keep a long list readable: one page of ten rows plus the pager. */
    function slicePage(list, page) {
      return list.slice((Math.max(1, page) - 1) * PAGE_SIZE, Math.max(1, page) * PAGE_SIZE)
    }

    function Pager(props) {
      const total = props.total || 0
      const size = props.size || PAGE_SIZE
      const pages = Math.max(1, Math.ceil(total / size))
      const at = Math.min(Math.max(1, props.page || 1), pages)
      if (pages <= 1) return null
      return h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, padding: '6px 0', fontSize: T.font.meta, color: C.sub } }, [
        h(Btn, { key: 'prev', small: true, disabled: at <= 1, onClick: () => props.onChange(at - 1) }, '上一页'),
        h('span', { key: 'at' }, '第 ' + at + ' / ' + pages + ' 页 · 共 ' + total + ' 条'),
        h(Btn, { key: 'next', small: true, disabled: at >= pages, onClick: () => props.onChange(at + 1) }, '下一页'),
      ])
    }

    const MILESTONE_FIELDS_UI = [
      ['reviewedAt', '评审完成'],
      ['submittedAt', '开发完成'],
      ['testedAt', '测试完成'],
      ['uatAt', 'UAT 完成'],
      ['pilotAt', '试点完成'],
      ['releasedAt', '上线推广'],
    ]

    const ROLE_UI = [
      ['pm', '产品经理'],
      ['tech', '技术负责人'],
      ['test', '测试负责人'],
      ['implement', '实施负责人'],
    ]

    /** Edit the owner, the four role slots and the six milestone dates of one requirement. */
    function PeopleModal({ item, users, onClose, onSaved }) {
      const [ownerId, setOwnerId] = useState(item.ownerId || '')
      const [roles, setRoles] = useState(item.roles || {})
      const [times, setTimes] = useState(function () {
        const source = item.milestones || {}
        const next = {}
        for (const pair of MILESTONE_FIELDS_UI) next[pair[0]] = (source[pair[0]] || '').slice(0, 16)
        return next
      })
      const [busy, setBusy] = useState('')
      const [error, setError] = useState('')

      async function save() {
        setBusy('save')
        setError('')
        try {
          await api('/requirements/' + item.id + '/people', { method: 'PATCH', body: { ownerId, roles } })
          await api('/requirements/' + item.id + '/milestones', { method: 'PATCH', body: times })
          onSaved()
        } catch (err) {
          setError(err.message)
        } finally {
          setBusy('')
        }
      }

      return h(Modal, { title: '人员与关键时间 · ' + (item.code || item.title), onClose, wide: true }, [
        h('div', { key: 'p', style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 8 } }, [
          h(Field, { key: 'owner', label: '负责人' }, h('select', {
            value: ownerId,
            onChange: (e) => setOwnerId(e.target.value),
            style: inputCss,
          }, [h('option', { key: '', value: '' }, '未指定')].concat(users.map((user) => h('option', { key: user.id, value: user.id }, user.name + ' · ' + user.title))))),
        ].concat(ROLE_UI.map((pair) => h(Field, { key: pair[0], label: pair[1] }, h('select', {
          value: roles[pair[0]] || '',
          onChange: (e) => setRoles(Object.assign({}, roles, { [pair[0]]: e.target.value })),
          style: inputCss,
        }, [h('option', { key: '', value: '' }, '未指定')].concat(users.map((user) => h('option', { key: user.id, value: user.id }, user.name)))))))),
        h('div', { key: 'm', style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 8, marginTop: 8 } },
          MILESTONE_FIELDS_UI.map((pair) => h(Field, { key: pair[0], label: pair[1] }, h('input', {
            type: 'datetime-local',
            value: times[pair[0]] || '',
            onChange: (e) => setTimes(Object.assign({}, times, { [pair[0]]: e.target.value })),
            style: inputCss,
          })))),
        error ? h(Notice, { key: 'err', text: error, tone: 'error' }) : null,
        h('div', { key: 'f', style: { display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 12 } }, [
          h(Btn, { key: 'c', onClick: onClose }, '取消'),
          h(Btn, { key: 's', tone: 'primary', busy: busy === 'save', onClick: save }, '保存'),
        ]),
      ])
    }

    function RequirementsPanel({ projectId, onOpen }) {
      const reqs = useApi(projectId ? '/projects/' + projectId + '/requirements?limit=200' : '')
      const iterations = useApi(projectId ? '/projects/' + projectId + '/iterations' : '')
      const [keyword, setKeyword] = useState('')
      const [status, setStatus] = useState('')
      const [iterationId, setIterationId] = useState('')
      const [draft, setDraft] = useState({ title: '', sourceText: '' })
      const [notice, setNotice] = useState(null)
      const [busy, setBusy] = useState('')
      const [pendingPage, setPendingPage] = useState(1)
      const [poolPage, setPoolPage] = useState(1)
      const [selected, setSelected] = useState({})
      const [editing, setEditing] = useState(null)
      const [batchTo, setBatchTo] = useState('')
      const usersApi = useApi('/users')
      const users = usersApi.data ? usersApi.data.users || [] : []
      const all = reqs.data ? reqs.data.requirements || [] : []
      const filtered = all.filter((item) =>
        (!keyword || item.title.includes(keyword) || (item.code || '').includes(keyword.toUpperCase())) &&
        (!status || item.status === status) &&
        (!iterationId || item.iterationId === iterationId))
      const selectedIds = Object.keys(selected).filter((id) => selected[id])
      const pending = filtered.filter((item) => item.status === '需求调研中')
      const pool = filtered.filter((item) => item.status !== '需求调研中')
      const iterationOptions = iterations.data ? iterations.data.iterations || [] : []

      async function run(key, task) {
        setBusy(key)
        setNotice(null)
        try {
          await task()
          reqs.reload()
        } catch (err) {
          setNotice({ text: err.message, tone: 'error' })
        } finally {
          setBusy('')
        }
      }

      function create() {
        if (!draft.title.trim()) { setNotice({ text: '标题不能为空', tone: 'error' }); return }
        run('create', async () => {
          const body = await api('/projects/' + projectId + '/requirements', {
            method: 'POST', body: { title: draft.title.trim(), sourceText: draft.sourceText },
          })
          setDraft({ title: '', sourceText: '' })
          await onOpen(body.requirement.id)
        })
      }

      function row(item) {
        return h('div', { key: item.id, style: Object.assign({}, card, { padding: 8 }) }, [
          h('div', { key: 'h', style: rowCss }, [
            h('input', {
              key: 'sel', type: 'checkbox', checked: Boolean(selected[item.id]),
              onChange: (e) => setSelected((prev) => ({ ...prev, [item.id]: e.target.checked })),
            }),
            h('code', { key: 'c', style: { fontSize: 11, color: C.sub, minWidth: 108 } }, item.code || '待澄清'),
            h(Chip, { key: 's', tone: statusTone(item.status) }, item.status),
            item.level === 'epic' ? h(Chip, { key: 'lv', tone: C.violet || C.idle }, '史诗') : null,
            h('span', { key: 't', style: { flex: 1, fontSize: 12, minWidth: 180 } }, item.title),
            h('span', { key: 'it', style: { fontSize: 11, color: C.sub, minWidth: 96 } }, item.iterationName || '未排期'),
            h('span', { key: 'ow', style: { fontSize: 11, color: C.sub, minWidth: 72 } }, item.ownerName || '未指定负责人'),
            h('span', { key: 'sub', style: { fontSize: 11, color: C.sub, minWidth: 120 } }, (item.submitter && item.submitter.name) ? item.submitter.name + ' · ' + (item.submitter.department || '') : '未填提出方'),
            h('span', { key: 'ct', style: { fontSize: 11, color: C.sub, minWidth: 96 } }, (item.createdAt || '').slice(0, 10)),
            h(Btn, { key: 'edit', small: true, onClick: () => setEditing(item) }, '人员/时间'),
            h(Btn, { key: 'open', small: true, tone: 'primary', onClick: () => run('open-' + item.id, () => onOpen(item.id)) }, '打开会话'),
          ]),
          h('div', { key: 'm', style: Object.assign({}, rowCss, { marginTop: 6 }) }, [
            h('select', {
              key: 'sel',
              value: item.iterationId || '',
              onChange: (event) => run('assign-' + item.id, () => api('/requirements/' + item.id + '/iteration', {
                method: 'POST', body: event.target.value ? { iterationId: event.target.value } : {},
              })),
              style: inputCss,
            }, [h('option', { key: '', value: '' }, '未排期')].concat(iterationOptions.map((it) => h('option', { key: it.id, value: it.id }, it.name + ' · ' + it.status)))),
            h(Btn, {
              key: 'adv',
              busy: busy === 'adv-' + item.id,
              onClick: () => run('adv-' + item.id, () => api('/requirements/' + item.id + '/actions', {
                method: 'POST', body: { action: 'advance_status', payload: {}, summary: '页面推进' },
              })),
            }, '推进状态'),
          ]),
        ])
      }

      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12 } }, [
        h('div', { key: 'bar', style: rowCss }, [
          h('input', { key: 'k', placeholder: '搜索标题/编号', value: keyword, onChange: (e) => setKeyword(e.target.value), style: inputCss }),
          h('select', { key: 's', value: status, onChange: (e) => setStatus(e.target.value), style: inputCss },
            [''].concat(STATUS_NAMES).map((name) => h('option', { key: name || 'all', value: name }, name || '全部状态'))),
          h('select', { key: 'i', value: iterationId, onChange: (e) => setIterationId(e.target.value), style: inputCss },
            [h('option', { key: 'all', value: '' }, '全部迭代')].concat(iterationOptions.map((it) => h('option', { key: it.id, value: it.id }, it.name)))),
          h(Btn, { key: 'r', onClick: () => reqs.reload() }, '刷新'),
          h('span', { key: 'sp', style: { flex: 1 } }),
          h('span', { key: 'cnt', style: { fontSize: 11, color: C.sub } }, '共 ' + (reqs.data && reqs.data.total ? reqs.data.total : filtered.length) + ' 条'),
        ]),
        selectedIds.length
          ? h('div', { key: 'batch', style: Object.assign({}, card, { padding: 8, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }) }, [
              h('span', { key: 'n', style: { fontSize: 12 } }, '已选 ' + selectedIds.length + ' 条'),
              h('select', { key: 'to', value: batchTo, onChange: (e) => setBatchTo(e.target.value), style: inputCss },
                [h('option', { key: '', value: '' }, '目标状态…')].concat(STATUS_NAMES.map((name) => h('option', { key: name, value: name }, name)))),
              h(Btn, {
                key: 'go', tone: 'primary', busy: busy === 'batch',
                onClick: () => run('batch', async () => {
                  if (!batchTo) throw new Error('先选择目标状态')
                  const body = await api('/projects/' + projectId + '/advance-batch', { method: 'POST', body: { ids: selectedIds, to: batchTo } })
                  const failed = (body.results || []).filter((item) => !item.ok)
                  setNotice({ text: '批量更新完成：成功 ' + (body.succeeded || 0) + ' 条，失败 ' + (body.failed || 0) + (failed.length ? '（' + failed[0].reason + '）' : ''), tone: failed.length ? 'warn' : 'ok' })
                  setSelected({})
                  setBatchTo('')
                }),
              }, '批量更新状态'),
              h(Btn, { key: 'cl', onClick: () => setSelected({}) }, '清空选择'),
            ])
          : null,
        notice ? h(Notice, { key: 'n', text: notice.text, tone: notice.tone, onClose: () => setNotice(null) }) : null,
        h('div', { key: 'new', style: Object.assign({}, card, { padding: 10 }) }, [
          h('div', { key: 't', style: label }, '登记新需求'),
          h('input', { key: 'ti', placeholder: '一句话标题', value: draft.title, onChange: (e) => setDraft((prev) => ({ ...prev, title: e.target.value })), style: Object.assign({ width: '100%', marginBottom: 6 }, inputCss) }),
          h('textarea', { key: 'src', rows: 2, placeholder: '原始材料（可选）', value: draft.sourceText, onChange: (e) => setDraft((prev) => ({ ...prev, sourceText: e.target.value })), style: Object.assign({ width: '100%', marginBottom: 6 }, inputCss) }),
          h('div', { key: 'b', style: { textAlign: 'right' } }, [
            h(Btn, { key: 'c', tone: 'primary', busy: busy === 'create', onClick: create }, '登记并打开会话'),
          ]),
        ]),
        reqs.error ? h(Notice, { key: 'e', text: reqs.error, tone: 'error' }) : null,
        !reqs.data ? h(Spinner, { key: 'l' }) : h('div', { key: 'groups', style: { display: 'flex', flexDirection: 'column', gap: 12 } }, [
          h(Section, { key: 'pending', title: '待澄清箱（' + pending.length + '）' }, pending.length
            ? slicePage(pending, pendingPage).map(row).concat([h(Pager, { key: 'pg', page: pendingPage, total: pending.length, onChange: setPendingPage })])
            : h(Empty, { text: '没有待澄清需求' })),
          h(Section, { key: 'pool', title: '需求池（' + pool.length + '）' }, pool.length
            ? slicePage(pool, poolPage).map(row).concat([h(Pager, { key: 'pg', page: poolPage, total: pool.length, onChange: setPoolPage })])
            : h(Empty, { text: '还没有入池需求' })),
        ]),
        editing ? h(PeopleModal, { key: 'edit', item: editing, users, onClose: () => setEditing(null), onSaved: () => reqs.reload() }) : null,
      ])
    }

    function IterationsPanel({ projectId, onOpenIteration, onOpenPlan }) {
      const list = useApi(projectId ? '/projects/' + projectId + '/iterations' : '')
      const [form, setForm] = useState({ name: '', goal: '', startDate: '', endDate: '', capacityDays: 10 })
      const [creating, setCreating] = useState(false)
      const [detailId, setDetailId] = useState('')
      const [detail, setDetail] = useState(null)
      const [candidates, setCandidates] = useState(null)
      const [notice, setNotice] = useState(null)
      const [busy, setBusy] = useState('')
      const [iterPage, setIterPage] = useState(1)
      const input = inputCss

      async function run(key, task) {
        setBusy(key); setNotice(null)
        try {
          const result = await task()
          if (list.reload) list.reload()
          return result
        } catch (err) {
          setNotice({ text: err.message, tone: 'error' })
        } finally {
          setBusy('')
        }
      }
      async function openDetail(iterationId) {
        setDetailId(iterationId)
        setCandidates(null)
        const data = await run('detail', () => api('/projects/' + projectId + '/iterations/' + iterationId))
        setDetail(data)
      }
      async function refreshDetail() {
        if (!detailId) return
        setDetail(await api('/projects/' + projectId + '/iterations/' + detailId))
        if (list.reload) list.reload()
      }
      function create() {
        if (!form.name.trim()) { setNotice({ text: '迭代名称不能为空', tone: 'error' }); return }
        run('create', async () => {
          const body = await api('/projects/' + projectId + '/iterations', { method: 'POST', body: form })
          setForm({ name: '', goal: '', startDate: '', endDate: '', capacityDays: 10 })
          await openDetail(body.iteration.id)
        })
      }
      const iterations = list.data ? list.data.iterations || [] : []
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12 } }, [
        h('div', { key: 'new', style: { display: 'flex', alignItems: 'center', gap: T.space.sm } }, [
          h('strong', { key: 't', style: { fontSize: T.font.sub } }, '迭代（' + iterations.length + '）'),
          h('span', { key: 'sp', style: { flex: 1 } }),
          h(Btn, { key: 'b', tone: 'primary', onClick: () => { setNotice(null); setCreating(true) } }, '新增迭代'),
        ]),
        creating
          ? h(Modal, {
              key: 'modal',
              title: '新增迭代',
              onClose: () => setCreating(false),
              footer: [
                h(Btn, { key: 'c', onClick: () => setCreating(false) }, '取消'),
                h(Btn, { key: 'k', tone: 'primary', busy: busy === 'create', onClick: () => { create(); setCreating(false) } }, '创建迭代'),
              ],
            }, [
              h(Field, { key: 'n', label: '迭代名称' }, h('input', { value: form.name, onChange: (e) => setForm((prev) => ({ ...prev, name: e.target.value })), style: Object.assign({ width: '100%' }, input) })),
              h(Field, { key: 'g', label: '目标（可选）' }, h('input', { value: form.goal, onChange: (e) => setForm((prev) => ({ ...prev, goal: e.target.value })), style: Object.assign({ width: '100%' }, input) })),
              h('div', { key: 'd', style: { display: 'flex', gap: T.space.sm } }, [
                h(Field, { key: 's', label: '开始日期' }, h('input', { type: 'date', value: form.startDate, onChange: (e) => setForm((prev) => ({ ...prev, startDate: e.target.value })), style: Object.assign({ width: '100%' }, input) })),
                h(Field, { key: 'e', label: '结束日期' }, h('input', { type: 'date', value: form.endDate, onChange: (e) => setForm((prev) => ({ ...prev, endDate: e.target.value })), style: Object.assign({ width: '100%' }, input) })),
              ]),
              h(Field, { key: 'c', label: '容量（人日）' }, h('input', { type: 'number', min: 1, value: form.capacityDays, onChange: (e) => setForm((prev) => ({ ...prev, capacityDays: Number(e.target.value) || 1 })), style: Object.assign({ width: 120 }, input) })),
            ])
          : null,
        notice ? h(Notice, { key: 'n', text: notice.text, tone: notice.tone, onClose: () => setNotice(null) }) : null,
        !list.data ? h(Spinner, { key: 'l' }) : iterations.length === 0 ? h(Empty, { key: 'e', text: '还没有迭代。' }) : h('div', { key: 'rows', style: { display: 'flex', flexDirection: 'column', gap: 8 } },
          slicePage(iterations, iterPage).map((item) => h('div', { key: item.id, style: Object.assign({}, card, { padding: 10 }) }, [
            h('div', { key: 'h', style: rowCss }, [
              h('strong', { key: 'n', style: { fontSize: 13 } }, item.name),
              h(Chip, { key: 's', tone: item.status === 'released' ? C.ok : item.status === 'closed' ? C.idle : C.warn }, item.status),
              h('code', { key: 'c', style: { fontSize: 11, color: C.sub } }, item.code || ''),
              h('span', { key: 'd', style: { fontSize: 11, color: C.sub } }, (item.startDate || '未定') + ' → ' + (item.endDate || '未定')),
              h('span', { key: 'cap', style: { fontSize: 11, color: C.sub } }, '容量 ' + item.capacityDays + ' · 已排 ' + item.plannedDays + ' · 需求 ' + item.requirementCount + ' · 完成 ' + item.completedCount),
              h(Btn, { key: 'p', onClick: () => (onOpenPlan ? onOpenPlan(item.id) : openDetail(item.id)) }, '规划'),
              h(Btn, { key: 'v', onClick: () => (onOpenIteration ? onOpenIteration(item.id) : openDetail(item.id)) }, '详情'),
            ]),
            item.overCapacity ? h(Chip, { key: 'over', tone: C.err }, '超容量') : null,
          ]))),
        iterations.length ? h(Pager, { key: 'ipg', page: iterPage, total: iterations.length, onChange: setIterPage }) : null,
        detail ? h('div', { key: 'detail', style: Object.assign({}, card, { padding: 12 }) }, [
          h('div', { key: 'h', style: Object.assign({}, rowCss, { justifyContent: 'space-between' }) }, [
            h('strong', { key: 't', style: { fontSize: 13 } }, '迭代详情 · ' + (detail.iteration.name || '')),
            h('div', { key: 'ops', style: rowCss }, [
              h(Btn, { key: 'cand', onClick: () => run('cand', async () => setCandidates(await api('/projects/' + projectId + '/iterations/' + detailId + '/candidates'))) }, '候选需求'),
              h(Btn, { key: 'spec', busy: busy === 'spec', onClick: () => run('spec', async () => { await api('/projects/' + projectId + '/iterations/' + detailId + '/spec', { method: 'POST', body: {} }); await refreshDetail() }) }, '生成说明书'),
              h(Btn, { key: 'pub', busy: busy === 'pub', onClick: () => run('pub', async () => {
                const spec = (detail.specs || [])[0]
                if (!spec) throw new Error('先生成迭代说明书')
                await api('/iteration-specs/' + spec.id + '/publish', { method: 'POST', body: {} })
                await refreshDetail()
              }) }, '发布说明书'),
              h(Btn, { key: 'rel', tone: 'primary', busy: busy === 'rel', onClick: () => run('rel', async () => { await api('/projects/' + projectId + '/iterations/' + detailId + '/release', { method: 'POST', body: {} }); await refreshDetail() }) }, '发布迭代'),
            ]),
          ]),
          h('div', { key: 'stats', style: { fontSize: 12, color: C.sub, margin: '8px 0' } },
            '计划 ' + detail.plannedDays + ' / 容量 ' + detail.iteration.capacityDays + ' 人日' + (detail.overCapacity ? ' · 超容量' : '') + ' · 剩余 ' + detail.remainingDays + ' · 阻断 ' + (detail.blockers || []).length),
          h('div', { key: 'reqs', style: { display: 'flex', flexDirection: 'column', gap: 4 } }, (detail.requirements || []).map((req) =>
            h('div', { key: req.id, style: Object.assign({}, rowCss, { fontSize: 12 }) }, [
              h('code', { key: 'c', style: { color: C.sub } }, req.code || '待澄清'),
              h('span', { key: 't', style: { flex: 1 } }, req.title),
              h(Chip, { key: 's', tone: statusTone(req.status) }, req.status),
              h(Btn, { key: 'rm', onClick: () => run('rm-' + req.id, async () => { await api('/requirements/' + req.id + '/iteration', { method: 'POST', body: {} }); await refreshDetail() }) }, '移出'),
            ]))),
          (detail.specs || []).length ? h('div', { key: 'specs', style: { marginTop: 8, fontSize: 12 } }, [
            h('span', { key: 'l', style: label }, '迭代说明书'),
            ...(detail.specs || []).map((spec) => h('div', { key: spec.id, style: rowCss }, [
              h('span', { key: 'v' }, 'V' + spec.version + ' · ' + spec.status + (spec.stale ? ' · 已过期' : '')),
              h(Btn, { key: 'o', onClick: () => openInTab('/iteration-specs/' + spec.id + '/html') }, '打开 HTML'),
              spec.status !== 'published'
                ? h(Btn, { key: 'p', busy: busy === 'sp-' + spec.id, onClick: () => run('sp-' + spec.id, async () => { await api('/iteration-specs/' + spec.id + '/publish', { method: 'POST', body: {} }); await refreshDetail() }) }, '发布')
                : null,
            ])),
          ]) : null,
          candidates ? h('div', { key: 'cands', style: { marginTop: 10 } }, [
            h('div', { key: 't', style: label }, '候选需求（待开发及之后、未排期）'),
            (candidates.candidates || []).length === 0 ? h(Empty, { key: 'e', text: '暂无候选需求' }) : h('div', { key: 'l', style: { display: 'flex', flexDirection: 'column', gap: 4 } },
              (candidates.candidates || []).map((req) => h('div', { key: req.id, style: Object.assign({}, rowCss, { fontSize: 12 }) }, [
                h('code', { key: 'c', style: { color: C.sub } }, req.code || ''),
                h('span', { key: 't', style: { flex: 1 } }, req.title),
                h(Btn, { key: 'a', onClick: () => run('add-' + req.id, async () => { await api('/projects/' + projectId + '/iterations/' + detailId + '/assign', { method: 'POST', body: { requirementId: req.id } }); setCandidates(null); await refreshDetail() }) }, '加入迭代'),
              ]))),
          ]) : null,
        ]) : null,
      ])
    }

    function DeliverablesPanel({ projectId }) {
      const [kind, setKind] = useState('')
      const [keyword, setKeyword] = useState('')
      const query = '?limit=50' + (kind ? '&kind=' + encodeURIComponent(kind) : '') + (keyword ? '&keyword=' + encodeURIComponent(keyword) : '')
      const list = useApi(projectId ? '/projects/' + projectId + '/deliverables' + query : '')
      const summary = useApi(projectId ? '/projects/' + projectId + '/deliverables/summary' : '')
      const [detail, setDetail] = useState(null)
      const [error, setError] = useState('')
      const [busy, setBusy] = useState('')
      const [delPage, setDelPage] = useState(1)
      const kinds = [['', '全部'], ['clarification', '澄清纪要'], ['analysis', '需求分析'], ['prototype', '原型'], ['spec', '需求说明书'], ['flowchart', '流程图'], ['iteration-spec', '迭代说明书'], ['export', '导出文件']]

      async function open(item) {
        setError('')
        try {
          setDetail(await api('/projects/' + projectId + '/deliverables/' + item.kind + '/' + item.id))
        } catch (err) {
          setError(err.message)
        }
      }
      async function exportItem(item, format) {
        setBusy(item.kind + '-' + item.id + '-' + format)
        setError('')
        try {
          const body = await api('/projects/' + projectId + '/deliverables/' + item.kind + '/' + item.id + '/export', { method: 'POST', body: { format } })
          await downloadFile('/projects/' + projectId + '/exports/' + body.exportId + '/download', body.fileName)
          if (list.reload) list.reload()
        } catch (err) {
          setError(err.message)
        } finally {
          setBusy('')
        }
      }
      const items = list.data ? list.data.items || list.data.deliverables || [] : []
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12 } }, [
        summary.data ? h('div', { key: 'sum', style: { display: 'flex', gap: 8, flexWrap: 'wrap' } }, [
          h(StatCard, { key: 't', title: '交付物总数', value: summary.data.total || 0 }),
          ...(summary.data.counts ? Object.keys(summary.data.counts).map((key) => h(StatCard, { key, title: key, value: summary.data.counts[key] })) : []),
        ]) : null,
        h('div', { key: 'bar', style: rowCss }, [
          h('input', { key: 'k', placeholder: '搜索标题', value: keyword, onChange: (e) => setKeyword(e.target.value), style: inputCss }),
          h('select', { key: 'kind', value: kind, onChange: (e) => setKind(e.target.value), style: inputCss },
            kinds.map(([value, text]) => h('option', { key: value || 'all', value }, text))),
          h(Btn, { key: 'r', onClick: () => { list.reload(); if (summary.reload) summary.reload() } }, '刷新'),
        ]),
        error ? h(Notice, { key: 'e', text: error, tone: 'error' }) : null,
        !list.data ? h(Spinner, { key: 'l' }) : items.length === 0 ? h(Empty, { key: 'empty', text: '没有交付物。' })
          : h('div', { key: 'table', style: { display: 'flex', flexDirection: 'column', gap: 4 } },
              slicePage(items, delPage).map((item) => h('div', { key: item.kind + '-' + item.id, style: Object.assign({}, card, { padding: 8 }) }, [
                h('div', { key: 'h', style: rowCss }, [
                  h(Chip, { key: 'k', tone: C.idle }, item.kindLabel || item.kind),
                  h('code', { key: 'c', style: { fontSize: 11, color: C.sub } }, item.requirementCode || ''),
                  h('span', { key: 't', style: { flex: 1, fontSize: 12 } }, item.title),
                  item.version ? h('span', { key: 'v', style: { fontSize: 11, color: C.sub } }, 'V' + item.version) : null,
                  h('span', { key: 's', style: { fontSize: 11, color: item.stale ? C.warn : C.sub } }, (item.status || '') + (item.stale ? ' · 过期' : '')),
                  h(Btn, { key: 'o', onClick: () => open(item) }, '详情'),
                ]),
              ]))),
        items.length ? h(Pager, { key: 'dpg', page: delPage, total: items.length, onChange: setDelPage }) : null,
        detail ? h(Modal, {
          key: 'detail',
          title: (detail.item?.title || '交付物') + ' · ' + (detail.item?.kindLabel || ''),
          onClose: () => setDetail(null),
          wide: true,
          footer: detail.item && detail.item.kind !== 'export' ? [
            h(Btn, { key: 'h', busy: busy === detail.item.kind + '-' + detail.item.id + '-html', onClick: () => exportItem(detail.item, 'html') }, '导出 HTML'),
            h(Btn, { key: 'm', busy: busy === detail.item.kind + '-' + detail.item.id + '-markdown', onClick: () => exportItem(detail.item, 'markdown') }, '导出 Markdown'),
            h(Btn, { key: 'j', busy: busy === detail.item.kind + '-' + detail.item.id + '-json', onClick: () => exportItem(detail.item, 'json') }, '导出 JSON'),
          ] : null,
        }, h(DeliverablePreview, { detail })) : null,
      ])
    }

    function DeliverablePreview({ detail }) {
      const preview = detail.preview || {}
      if (preview.type === 'markdown') {
        return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } }, [
          preview.htmlUrl ? h('div', { key: 'o', style: rowCss }, [
            h(Btn, { key: 'b', tone: 'primary', onClick: () => openInTab(preview.htmlUrl) }, '在新标签页打开 HTML'),
          ]) : null,
          h('pre', {
            key: 'md',
            style: { whiteSpace: 'pre-wrap', fontSize: 12, lineHeight: 1.55, background: C.bg, padding: 10, borderRadius: 6, maxHeight: 480, overflow: 'auto' },
          }, preview.content || ''),
        ])
      }
      if (preview.type === 'json') {
        return h('pre', { style: { whiteSpace: 'pre-wrap', fontSize: 11, background: C.bg, padding: 10, borderRadius: 6, maxHeight: 480, overflow: 'auto' } }, JSON.stringify(preview.data || {}, null, 2))
      }
      if (preview.type === 'html') {
        return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } }, [
          h('div', { key: 'm', style: { fontSize: 12, color: C.sub } }, '渲染器：' + (preview.renderer || 'builtin')),
          h(Btn, { key: 'o', tone: 'primary', onClick: () => openInTab(preview.url || '') }, '在新标签页打开'),
          h('div', { key: 'hint', style: { fontSize: 11, color: C.sub } }, 'HTML 以 sandbox CSP 独立打开；工作台不内嵌 iframe。'),
        ])
      }
      if (preview.type === 'pages') {
        return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } }, [
          h('div', { key: 's', style: { fontSize: 11, color: C.sub } }, '页面 ' + (preview.summary ? preview.summary.pageCount : 0) + ' · 分析版本 ' + (preview.summary ? preview.summary.analysisVersion : '-')),
          ...(preview.pages || []).map((page, index) => h('div', { key: index, style: Object.assign({}, card, { padding: 8 }) }, [
            h('strong', { key: 'n', style: { fontSize: 12 } }, page.name || '页面 ' + (index + 1)),
            h('div', { key: 'f', style: { fontSize: 11, color: C.sub } }, (page.components || 0) + ' 个组件'),
          ])),
        ])
      }
      if (preview.type === 'file') {
        return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } }, [
          h('div', { key: 'm', style: { fontSize: 12 } }, (detail.item?.title || '') + ' · ' + (preview.size || 0) + ' 字节 · ' + (preview.contentType || '')),
          h('div', { key: 's', style: { fontSize: 11, color: C.sub, wordBreak: 'break-all' } }, 'sha256 ' + (preview.sha256 || '')),
          preview.downloadUrl ? h(Btn, { key: 'd', tone: 'primary', onClick: () => downloadFile(preview.downloadUrl, detail.item?.title || 'download') }, '下载文件') : null,
        ])
      }
      return h('pre', { style: { whiteSpace: 'pre-wrap', fontSize: 11, background: C.bg, padding: 10, borderRadius: 6, maxHeight: 420, overflow: 'auto' } }, JSON.stringify(detail, null, 2))
    }

    function SkillsPanel({ projectId }) {
      const library = useApi('/skills')
      const project = useApi(projectId ? '/projects/' + projectId + '/skills' : '')
      const [matrix, setMatrix] = useState(null)
      const [notice, setNotice] = useState(null)
      const [busy, setBusy] = useState('')
      const fileRef = React.useRef(null)

      useEffect(() => {
        if (!project.data) return
        const next = {}
        for (const skill of project.data.skills || []) {
          next[skill.slug] = {
            enabled: skill.binding ? Boolean(skill.binding.enabled) : false,
            stages: skill.binding ? skill.binding.stages || [] : [],
          }
        }
        setMatrix(next)
      }, [project.data])

      const stageKeys = project.data ? project.data.stages || [] : []
      const stageLabels = project.data ? project.data.stageLabels || {} : {}
      const skills = project.data ? project.data.skills || [] : (library.data ? library.data.skills || [] : [])

      async function run(key, task) {
        setBusy(key); setNotice(null)
        try {
          const result = await task()
          if (project.reload) project.reload()
          if (library.reload) library.reload()
          return result
        } catch (err) {
          setNotice({ text: err.message, tone: 'error' })
        } finally {
          setBusy('')
        }
      }

      function toggleStage(slug, stage) {
        setMatrix((prev) => {
          const current = prev[slug] || { enabled: false, stages: [] }
          const stages = current.stages.includes(stage) ? current.stages.filter((item) => item !== stage) : current.stages.concat(stage)
          return Object.assign({}, prev, { [slug]: { enabled: stages.length > 0 ? true : current.enabled, stages } })
        })
      }
      function toggleEnabled(slug) {
        setMatrix((prev) => {
          const current = prev[slug] || { enabled: false, stages: [] }
          return Object.assign({}, prev, { [slug]: Object.assign({}, current, { enabled: !current.enabled }) })
        })
      }
      function save() {
        const bindings = Object.keys(matrix || {}).map((slug) => ({ slug, enabled: matrix[slug].enabled, stages: matrix[slug].stages }))
        run('save', () => api('/projects/' + projectId + '/skills', { method: 'PUT', body: { bindings } }))
      }
      async function importZip(file) {
        if (!file) return
        const reader = new FileReader()
        reader.onload = () => run('import', async () => {
          const base64 = String(reader.result || '').split(',')[1] || ''
          const result = await api('/skills/import', { method: 'POST', body: { fileName: file.name, contentBase64: base64 } })
          return result
        })
        reader.readAsDataURL(file)
      }
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12 } }, [
        h('div', { key: 'bar', style: rowCss }, [
          h(Btn, { key: 'imp', busy: busy === 'import', onClick: () => fileRef.current && fileRef.current.click() }, '导入技能包…'),
          h('input', { key: 'f', ref: fileRef, type: 'file', accept: '.zip', style: { display: 'none' }, onChange: (e) => { importZip(e.target.files && e.target.files[0]); e.target.value = '' } }),
          h(Btn, { key: 'save', tone: 'primary', busy: busy === 'save', disabled: !projectId, onClick: save }, '保存项目绑定'),
          h(Btn, { key: 'mat', busy: busy === 'mat', disabled: !projectId, onClick: () => run('mat', () => api('/projects/' + projectId + '/skills/materialize', { method: 'POST', body: {} })) }, '重新物化'),
          h('span', { key: 'hint', style: { fontSize: 11, color: C.sub } }, '绑定后整目录复制到项目 .dsh/skills，由 DSH 技能目录自动发现。'),
        ]),
        notice ? h(Notice, { key: 'n', text: notice.text, tone: notice.tone, onClose: () => setNotice(null) }) : null,
        !project.data ? h(Spinner, { key: 'l' }) : h('div', { key: 'matrix', style: { overflowX: 'auto' } }, h('table', { style: { width: '100%', borderCollapse: 'collapse', fontSize: 12 } }, [
          h('thead', { key: 'h' }, h('tr', null, [
            h('th', { key: 'n', style: { textAlign: 'left', padding: 6, borderBottom: '1px solid ' + C.border } }, '技能'),
            h('th', { key: 'e', style: { padding: 6, borderBottom: '1px solid ' + C.border } }, '启用'),
            ...stageKeys.map((stage) => h('th', { key: stage, style: { padding: 6, borderBottom: '1px solid ' + C.border, whiteSpace: 'nowrap' } }, stageLabels[stage] || stage)),
            h('th', { key: 'm', style: { padding: 6, borderBottom: '1px solid ' + C.border } }, '物化'),
          ])),
          h('tbody', { key: 'b' }, skills.map((skill) => h('tr', { key: skill.slug }, [
            h('td', { key: 'n', style: { padding: 6, borderBottom: '1px solid ' + C.border } }, [
              h('div', { key: 't' }, skill.name + ' · ' + skill.version),
              h('div', { key: 'd', style: { fontSize: 11, color: C.sub, maxWidth: 320 } }, skill.description || ''),
            ]),
            h('td', { key: 'e', style: { padding: 6, borderBottom: '1px solid ' + C.border, textAlign: 'center' } },
              h('input', { type: 'checkbox', checked: Boolean(matrix && matrix[skill.slug] && matrix[skill.slug].enabled), onChange: () => toggleEnabled(skill.slug) })),
            ...stageKeys.map((stage) => h('td', { key: stage, style: { padding: 6, borderBottom: '1px solid ' + C.border, textAlign: 'center' } },
              h('input', {
                type: 'checkbox',
                checked: Boolean(matrix && matrix[skill.slug] && matrix[skill.slug].stages.includes(stage)),
                onChange: () => toggleStage(skill.slug, stage),
              }))),
            h('td', { key: 'm', style: { padding: 6, borderBottom: '1px solid ' + C.border, fontSize: 11, color: skill.binding && skill.binding.materializedVersion ? C.ok : C.sub } },
              skill.binding && skill.binding.materializedVersion ? '已物化' : '未物化'),
          ]))),
        ])),
      ])
    }

    function SettingsSkills() {
      usePalette()
      const library = useApi('/skills')
      const [notice, setNotice] = useState(null)
      const fileRef = React.useRef(null)
      const skills = library.data ? library.data.skills || [] : []
      function importZip(file) {
        if (!file) return
        const reader = new FileReader()
        reader.onload = async () => {
          try {
            const base64 = String(reader.result || '').split(',')[1] || ''
            await api('/skills/import', { method: 'POST', body: { fileName: file.name, contentBase64: base64 } })
            setNotice({ text: '技能包已导入。', tone: 'ok' })
            library.reload()
          } catch (err) {
            setNotice({ text: err.message, tone: 'error' })
          }
        }
        reader.readAsDataURL(file)
      }
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10, fontSize: 13, color: C.text } }, [
        h('div', { key: 'h', style: { fontSize: 12, color: C.sub } }, '全局技能库；项目级的启用与环节绑定在「Pmdesk → 技能」中配置。'),
        notice ? h(Notice, { key: 'n', text: notice.text, tone: notice.tone, onClose: () => setNotice(null) }) : null,
        h('div', { key: 'bar', style: rowCss }, [
          h(Btn, { key: 'i', onClick: () => fileRef.current && fileRef.current.click() }, '导入技能包…'),
          h('input', { key: 'f', ref: fileRef, type: 'file', accept: '.zip', style: { display: 'none' }, onChange: (e) => { importZip(e.target.files && e.target.files[0]); e.target.value = '' } }),
        ]),
        !library.data ? h(Spinner, { key: 'l' }) : h('div', { key: 'list', style: { display: 'flex', flexDirection: 'column', gap: 4 } },
          skills.map((skill) => h('div', { key: skill.slug, style: Object.assign({}, card, { padding: 8 }) }, [
            h('div', { key: 't', style: { fontSize: 12 } }, skill.name + ' · ' + skill.version + (skill.builtin ? ' · 内置' : ' · 导入')),
            h('div', { key: 'd', style: { fontSize: 11, color: C.sub } }, skill.description || ''),
          ]))),
      ])
    }

    function ProjectInfoPanel({ projectId, onSaved }) {
      const profile = useApi(projectId ? '/projects/' + projectId + '/profile' : '')
      const [form, setForm] = useState(null)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState('')
      useEffect(() => {
        const data = profile.data
        if (!data) return
        setForm({
          name: data.name || '',
          description: data.description || '',
          background: data.background || '',
          ownerOrg: data.ownerOrg || '',
          goals: (data.goals || []).join('\n'),
        })
      }, [profile.data])
      if (!projectId) return h(Empty, { text: '先选择一个项目。' })
      if (!profile.data) return profile.error ? h(Notice, { text: profile.error, tone: 'error' }) : h(Spinner)
      const field = (key, text, multiline) =>
        h('label', { key, style: { display: 'block', marginBottom: T.space.md } }, [
          h('span', { key: 'l', style: label }, text),
          multiline
            ? h('textarea', {
                key: 'v',
                rows: 3,
                value: form ? form[key] : '',
                onChange: (e) => setForm((prev) => Object.assign({}, prev, { [key]: e.target.value })),
                style: Object.assign({ width: '100%', resize: 'vertical' }, inputCss),
              })
            : h('input', {
                key: 'v',
                value: form ? form[key] : '',
                onChange: (e) => setForm((prev) => Object.assign({}, prev, { [key]: e.target.value })),
                style: Object.assign({ width: '100%' }, inputCss),
              }),
        ])
      async function save() {
        setBusy(true)
        setError('')
        try {
          await api('/projects/' + projectId + '/profile', {
            method: 'POST',
            body: {
              description: form.description,
              background: form.background,
              ownerOrg: form.ownerOrg,
              goals: form.goals.split('\n').map((line) => line.trim()).filter(Boolean),
            },
          })
          profile.reload()
          if (onSaved) onSaved()
        } catch (err) {
          setError(err.message)
        } finally {
          setBusy(false)
        }
      }
      return h('div', { style: card }, [
        h('div', { key: 'h', style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: T.space.md } }, [
          h('strong', { key: 't', style: { fontSize: T.font.sub } }, '项目画像'),
          h('code', { key: 'c', style: { fontSize: T.font.meta, color: C.sub } }, profile.data.code),
          h('span', { key: 'sp', style: { flex: 1 } }),
          h(Btn, { key: 's', tone: 'primary', busy, onClick: save }, '保存'),
        ]),
        error ? h(Notice, { key: 'e', text: error, tone: 'error' }) : null,
        h('div', { key: 'g', style: { fontSize: T.font.meta, color: C.sub, marginBottom: T.space.md } },
          '画像用于技能执行时的上下文；应用与约定在生成分析/说明书时被引用。'),
        field('description', '一句话描述'),
        field('background', '背景', true),
        field('ownerOrg', '归属组织'),
        field('goals', '目标（每行一条）', true),
        h('div', { key: 'scope', style: { fontSize: T.font.small, color: C.sub } },
          '系统范围：' + JSON.stringify(profile.data.systemScope || {}) + ' · 企业范围：' + JSON.stringify(profile.data.enterpriseScope || {})),
      ])
    }

    function UsersPanel() {
      const data = useApi('/users')
      if (!data.data) return data.error ? h(Notice, { text: data.error, tone: 'error' }) : h(Spinner)
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: T.space.lg } }, [
        h('div', { key: 'u', style: card }, [
          h('div', { key: 't', style: { fontSize: T.font.sub, fontWeight: 600, marginBottom: T.space.md } }, '本机用户'),
          h('div', { key: 'l', style: { display: 'flex', flexDirection: 'column', gap: T.space.sm } },
            (data.data.users || []).map((user) =>
              h('div', { key: user.id, style: { display: 'flex', gap: 8, alignItems: 'center', fontSize: T.font.body } }, [
                h('span', { key: 'n', style: { fontWeight: 500 } }, user.name || user.id),
                h('code', { key: 'i', style: { fontSize: T.font.meta, color: C.sub } }, user.id),
                h(Chip, { key: 'r', tone: C.brand }, (data.data.roleLabels || {})[user.role] || user.role),
                h('span', { key: 't2', style: { fontSize: T.font.meta, color: C.sub } }, user.title || ''),
              ]))),
        ]),
        h('div', { key: 'p', style: card }, [
          h('div', { key: 't', style: { fontSize: T.font.sub, fontWeight: 600, marginBottom: T.space.sm } }, '角色权限矩阵'),
          h('div', { key: 'hint', style: { fontSize: T.font.meta, color: C.sub, marginBottom: T.space.md } },
            '只读；服务端按动作校验，前端仅做展示与身份切换。'),
          ...(data.data.roles || []).map((role) =>
            h('div', { key: role, style: { marginBottom: T.space.sm } }, [
              h('div', { key: 'r', style: { fontSize: T.font.small, fontWeight: 500, marginBottom: 2 } },
                ((data.data.roleLabels || {})[role] || role) + ' · ' + role),
              h('div', { key: 'a', style: { fontSize: T.font.meta, color: C.sub, lineHeight: 1.6 } },
                ((data.data.permissions || {})[role] || []).join('、')),
            ])),
        ]),
      ])
    }

    function AuditsPanel({ projectId }) {
      const data = useApi(projectId ? '/projects/' + projectId + '/audits?limit=100' : '')
      if (!projectId) return h(Empty, { text: '先选择一个项目。' })
      if (!data.data) return data.error ? h(Notice, { text: data.error, tone: 'error' }) : h(Spinner)
      const rows = data.data.audits || []
      return h('div', { style: card }, [
        h('div', { key: 'h', style: { display: 'flex', alignItems: 'center', marginBottom: T.space.md } }, [
          h('strong', { key: 't', style: { fontSize: T.font.sub } }, '审计记录'),
          h('span', { key: 'c', style: { marginLeft: 8, fontSize: T.font.meta, color: C.sub } }, '最近 ' + rows.length + ' 条'),
        ]),
        rows.length === 0
          ? h(Empty, { key: 'e', text: '还没有审计记录。' })
          : h('div', { key: 'l', style: { display: 'flex', flexDirection: 'column' } },
              rows.map((row) =>
                h('div', {
                  key: row.id,
                  style: { display: 'flex', gap: 10, alignItems: 'baseline', padding: '6px 0', borderBottom: '1px solid ' + C.border, fontSize: T.font.small },
                }, [
                  h('span', { key: 't', style: { fontSize: T.font.meta, color: C.sub, width: 130, flexShrink: 0 } }, fmt(row.createdAt)),
                  h('span', { key: 'a', style: { fontWeight: 500, width: 180, flexShrink: 0 } }, row.action),
                  h('span', { key: 'o', style: { flex: 1, color: C.sub, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                    (row.objectType || '') + (row.objectId ? ' · ' + row.objectId : '')),
                  h('code', { key: 'u', style: { fontSize: T.font.meta, color: C.sub } }, row.userId || ''),
                ]))),
      ])
    }


    function BarChart({ title, data, tone }) {
      const entries = Object.keys(data || {}).map((key) => [key, Number(data[key]) || 0]).filter((entry) => entry[1] > 0)
      const max = entries.reduce((top, entry) => Math.max(top, entry[1]), 0) || 1
      return h(Section, { title: title }, entries.length
        ? entries.map(([label, value]) => h('div', { key: label, style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 } }, [
            h('span', { key: 'l', style: { width: 120, fontSize: 12, color: C.sub, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, label),
            h('span', { key: 'b', style: { flex: 1, height: 10, borderRadius: 999, background: C.layer2, overflow: 'hidden' } }, [
              h('span', { key: 'i', style: { display: 'block', height: '100%', width: Math.round((value / max) * 100) + '%', background: tone || C.brand, borderRadius: 999 } }),
            ]),
            h('span', { key: 'v', style: { fontSize: 12, width: 32, textAlign: 'right', color: C.text } }, String(value)),
          ]))
        : [h('div', { key: 'e', style: { fontSize: 12, color: C.sub } }, '暂无数据')])
    }

    function DocsPanel({ projectId, section }) {
      const data = useApi(projectId ? '/projects/' + projectId + '/docs' : '')
      const [preview, setPreview] = useState(null)
      const [busy, setBusy] = useState('')
      const [notice, setNotice] = useState(null)
      const info = data.data && data.data.sections ? data.data.sections[section] : null
      async function open(item) {
        setBusy(item.relPath)
        try {
          const body = await api('/projects/' + projectId + '/docs/content?path=' + encodeURIComponent(item.relPath))
          setPreview({ item, content: body.content, previewable: body.previewable })
        } catch (error) {
          setNotice({ text: error.message, tone: 'error' })
        } finally {
          setBusy('')
        }
      }
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: T.space.md } }, [
        notice ? h(Notice, { key: 'n', text: notice.text, tone: notice.tone, onClose: () => setNotice(null) }) : null,
        h(Section, { key: 'list', title: (section === 'baseline' ? '产品基线' : '设计规范') + '（' + (info ? info.items.length : 0) + '）' }, [
          h('div', { key: 'hint', style: { fontSize: 12, color: C.sub, marginBottom: 8 } },
            '文件存放在项目工作区 ' + (info ? info.folder : '') + '/ 目录；可在需求会话里让 Pmdesk 按技能生成或更新最新版本。'),
          !info || !info.items.length
            ? h('div', { key: 'e', style: { fontSize: 12, color: C.sub } }, '还没有文件。把历史文档放到该目录，或在会话里说「更新产品基线」。')
            : info.items.map((item) => h('div', { key: item.relPath, style: Object.assign({}, card, { padding: 10, marginBottom: 8 }) }, [
                h('div', { key: 'r', style: { display: 'flex', alignItems: 'center', gap: 8 } }, [
                  h('code', { key: 'p', style: { fontSize: 11, color: C.sub } }, item.relPath),
                  h('span', { key: 'sp', style: { flex: 1 } }),
                  h('span', { key: 's', style: { fontSize: 11, color: C.sub } }, Math.max(1, Math.round(item.bytes / 1024)) + ' KB · ' + String(item.updatedAt).slice(0, 10)),
                  h(Btn, { key: 'v', small: true, busy: busy === item.relPath, onClick: () => open(item) }, item.previewable ? '预览' : '不可预览'),
                ]),
              ])),
        ]),
        preview
          ? h(Section, { key: 'pv', title: '预览 · ' + preview.item.relPath }, [
              h('div', { key: 'c', style: { maxHeight: '52vh', overflow: 'auto', border: '1px solid ' + C.border, borderRadius: T.radius.box, padding: 12, background: C.layer1 } },
                preview.previewable
                  ? h('div', { dangerouslySetInnerHTML: { __html: /\.(md|markdown)$/i.test(preview.item.relPath) ? markdownToHtml(preview.content) : preview.content } })
                  : h('div', { style: { fontSize: 12, color: C.sub } }, '该类型不支持内联预览，请在侧栏或系统程序中打开。')),
            ])
          : null,
      ])
    }

    function SettingsHome({ projectId, onRefresh }) {
      const [tab, setTab] = useState('project')
      const tabs = [
        { key: 'project', label: '项目信息' },
        { key: 'people', label: '人员与角色' },
        { key: 'statuses', label: '状态字典' },
        { key: 'baseline', label: '产品基线' },
        { key: 'design', label: '设计规范' },
        { key: 'skills', label: '技能管理' },
        { key: 'model', label: '模型与凭据' },
        { key: 'audit', label: '审计' },
        { key: 'outputs', label: '输出策略' },
        { key: 'danger', label: '危险操作' },
      ]
      const panel = tab === 'project'
        ? h(ProjectInfoPanel, { key: 'p', projectId, onSaved: onRefresh })
        : tab === 'baseline'
          ? h(DocsPanel, { key: 'bl', projectId, section: 'baseline' })
          : tab === 'design'
            ? h(DocsPanel, { key: 'dg', projectId, section: 'design' })
        : tab === 'skills'
          ? h(SkillsPanel, { key: 's', projectId })
          : tab === 'people'
            ? h(UsersPanel, { key: 'u' })
            : tab === 'audit'
              ? h(AuditsPanel, { key: 'a', projectId })
              : h(SettingsValuesPanel, { key: 'v', projectId, section: tab, onSaved: onRefresh })
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: T.space.lg } }, [
        h(SegmentedTabs, { key: 'tabs', items: tabs, value: tab, onChange: setTab }),
        panel,
      ])
    }

    function SettingsValuesPanel({ projectId, section, onSaved }) {
      const scope = projectId || 'global'
      const data = useApi(projectId ? '/settings/' + projectId + '/sections/' + section : '')
      const [draft, setDraft] = useState(null)
      const [busy, setBusy] = useState('')
      const [notice, setNotice] = useState(null)
      const values = draft || (data.data && data.data.values) || {}
      function set(key, value) {
        setDraft(Object.assign({}, values, { [key]: value }))
      }
      async function save() {
        setBusy('save')
        setNotice(null)
        try {
          let confirm
        if (section === 'danger') {
          confirm = window.prompt('危险操作需要二次确认，请输入「确认」后继续', '')
          if (confirm !== '确认') return
        }
        await api('/settings/' + scope, { method: 'PUT', body: { values, confirm } })
          setDraft(null)
          setNotice({ text: '已保存', tone: 'ok' })
          if (onSaved) onSaved()
          data.reload()
        } catch (error) {
          setNotice({ text: error.message, tone: 'error' })
        } finally {
          setBusy('')
        }
      }
      if (data.loading) return h(Spinner, { text: '读取设置…' })
      if (data.error) {
        return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } }, [
          h(Notice, { key: 'e', text: data.error, tone: 'error' }),
          h('div', { key: 'r' }, h(Btn, { small: true, onClick: () => data.reload() }, '重试')),
        ])
      }
      const keys = Object.keys(values)
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: T.space.md } }, [
        notice ? h(Notice, { key: 'n', text: notice.text, tone: notice.tone }) : null,
        h('div', { key: 'card', style: card }, keys.length
          ? keys.map((key) => {
            const value = values[key]
            const label = key.slice(section.length + 1)
            if (typeof value === 'boolean') {
              return h('label', { key, style: { display: 'flex', alignItems: 'center', gap: 8, padding: '6px 0', fontSize: T.font.body } }, [
                h('input', { key: 'i', type: 'checkbox', checked: value, onChange: (event) => set(key, event.target.checked) }),
                h('span', { key: 'l' }, key),
              ])
            }
            if (value && typeof value === 'object') {
              return h('div', { key, style: { display: 'flex', flexDirection: 'column', gap: 4, padding: '6px 0' } }, [
                h('div', { key: 'l', style: { fontSize: T.font.small, color: C.sub } }, key),
                h('textarea', {
                  key: 't', rows: 4, defaultValue: JSON.stringify(value, null, 2),
                  onChange: (event) => {
                    try { set(key, JSON.parse(event.target.value)) } catch { /* keep the last valid value */ }
                  },
                  style: Object.assign({}, inputCss, { fontFamily: 'ui-monospace, monospace', fontSize: T.font.small }),
                }),
              ])
            }
            return h('div', { key, style: { display: 'flex', flexDirection: 'column', gap: 4, padding: '6px 0' } }, [
              h('div', { key: 'l', style: { fontSize: T.font.small, color: C.sub } }, key),
              h('input', {
                key: 'i', type: 'text', defaultValue: value == null ? '' : String(value),
                onChange: (event) => set(key, event.target.value), style: inputCss,
              }),
            ])
          })
          : h(Empty, { key: 'e', text: '这个分区还没有可配置项' })),
        h('div', { key: 'actions', style: { display: 'flex', gap: 8 } }, [
          h(Btn, { key: 's', primary: true, busy: busy === 'save', onClick: save }, '保存设置'),
          h(Btn, { key: 'r', onClick: () => { setDraft(null); data.reload() } }, '重新读取'),
        ]),
        h('div', { key: 'hint', style: { fontSize: T.font.small, color: C.sub } }, '作用域：' + (projectId ? '项目 ' + projectId + '（未设置时回落到全局）' : '全局')),
      ])
    }

    // Clarify page: the single registration entry. Left = pending box + pool,
    // right = the registration form that jumps straight into the requirement page.
    function ClarifyPage({ projectId, onManage }) {
      const reqs = useApi(projectId ? '/projects/' + projectId + '/requirements?limit=200' : '')
      const [draft, setDraft] = useState({ title: '', sourceText: '' })
      const [notice, setNotice] = useState(null)
      const [busy, setBusy] = useState('')
      const all = reqs.data ? reqs.data.requirements || [] : []
      const pending = all.filter((item) => item.status === '需求调研中')
      const pool = all.filter((item) => item.status !== '需求调研中')

      async function submit() {
        if (!draft.title.trim()) {
          setNotice({ text: '标题不能为空', tone: 'error' })
          return
        }
        setBusy('create')
        setNotice(null)
        try {
          const body = await api('/projects/' + projectId + '/requirements', {
            method: 'POST',
            body: { title: draft.title.trim(), sourceText: draft.sourceText },
          })
          setDraft({ title: '', sourceText: '' })
          setNotice({ text: '已登记，进入需求管理页继续澄清。', tone: 'ok' })
          onManage(body.requirement.id)
        } catch (error) {
          setNotice({ text: error.message, tone: 'error' })
        } finally {
          setBusy('')
        }
      }

      function line(item) {
        return h('button', {
          key: item.id,
          type: 'button',
          onClick: () => onManage(item.id),
          style: {
            display: 'flex', alignItems: 'center', gap: 8, width: '100%', textAlign: 'left',
            padding: '8px 10px', borderRadius: T.radius.control, border: '1px solid transparent',
            background: 'transparent', color: C.text, cursor: 'pointer', fontSize: T.font.body,
          },
          onMouseEnter: (event) => { event.currentTarget.style.background = C.layer2 },
          onMouseLeave: (event) => { event.currentTarget.style.background = 'transparent' },
        }, [
          h('code', { key: 'c', style: { fontSize: T.font.meta, color: C.sub, minWidth: 118 } }, item.code || '待澄清'),
          h(Chip, { key: 's', tone: statusTone(item.status) }, item.status),
          h('span', { key: 't', style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, item.title),
        ])
      }

      return h('div', { style: { display: 'flex', gap: T.space.lg, alignItems: 'flex-start' } }, [
        h('div', { key: 'left', style: Object.assign({}, card, { width: 380, flexShrink: 0, maxHeight: 'calc(100vh - 160px)', overflow: 'auto' }) }, [
          h(Section, { key: 'p', title: '待澄清箱（' + pending.length + '）' }, [
            pending.length ? h('div', { key: 'l', style: { display: 'flex', flexDirection: 'column', gap: 2 } }, pending.map(line))
              : h(Empty, { key: 'e', text: '没有待澄清需求' }),
          ]),
          h(Section, { key: 'r', title: '需求池（' + pool.length + '）' }, [
            pool.length ? h('div', { key: 'l', style: { display: 'flex', flexDirection: 'column', gap: 2 } }, pool.map(line))
              : h(Empty, { key: 'e', text: '还没有入池需求' }),
          ]),
        ]),
        h('div', { key: 'right', style: Object.assign({}, card, { flex: 1, minWidth: 0 }) }, [
          h('h3', { key: 't', style: { fontSize: T.font.sub, fontWeight: 600, margin: '0 0 ' + T.space.md + 'px' } }, '需求澄清'),
          h('div', { key: 'd', style: { fontSize: T.font.small, color: C.sub, marginBottom: T.space.md } },
            '登记即进入需求管理页，不新开会话。澄清清单齐全后可在管理页确认入池并分配编号。'),
          notice ? h(Notice, { key: 'n', text: notice.text, tone: notice.tone, onClose: () => setNotice(null) }) : null,
          h('div', { key: 'f', style: { display: 'flex', flexDirection: 'column', gap: T.space.sm } }, [
            h(Field, { key: 'ti', label: '需求标题' }, h('input', {
              placeholder: '一句话说清要解决的问题',
              value: draft.title,
              onChange: (event) => setDraft((prev) => ({ ...prev, title: event.target.value })),
              style: Object.assign({ width: '100%' }, inputCss),
            })),
            h(Field, { key: 'sr', label: '原始材料（可选）' }, h('textarea', {
              rows: 8,
              placeholder: '粘贴会议记录、聊天记录或文档片段；多条诉求可用空行或序号分段。',
              value: draft.sourceText,
              onChange: (event) => setDraft((prev) => ({ ...prev, sourceText: event.target.value })),
              style: Object.assign({ width: '100%', resize: 'vertical' }, inputCss),
            })),
            h('div', { key: 'b', style: { display: 'flex', justifyContent: 'flex-end', marginTop: T.space.sm } }, [
              h(Btn, { tone: 'primary', busy: busy === 'create', onClick: submit }, '澄清需求'),
            ]),
          ]),
        ]),
      ])
    }

    // Pool page: browsing only, creation happens in a modal.
    function PoolPage({ projectId, onManage, onDetail }) {
      const reqs = useApi(projectId ? '/projects/' + projectId + '/requirements?limit=200' : '')
      const iterations = useApi(projectId ? '/projects/' + projectId + '/iterations' : '')
      const [keyword, setKeyword] = useState('')
      const [status, setStatus] = useState('')
      const [iterationId, setIterationId] = useState('')
      const [creating, setCreating] = useState(false)
      const [draft, setDraft] = useState({ title: '', sourceText: '' })
      const [notice, setNotice] = useState(null)
      const [busy, setBusy] = useState('')
      const [poolPage, setPoolPage] = useState(1)
      const all = reqs.data ? reqs.data.requirements || [] : []
      const iterationOptions = iterations.data ? iterations.data.iterations || [] : []
      const rows = all.filter((item) =>
        (!keyword || item.title.includes(keyword) || (item.code || '').toUpperCase().includes(keyword.toUpperCase())) &&
        (!status || item.status === status) &&
        (!iterationId || item.iterationId === iterationId))

      async function create() {
        if (!draft.title.trim()) { setNotice({ text: '标题不能为空', tone: 'error' }); return }
        setBusy('create')
        try {
          await api('/projects/' + projectId + '/requirements', { method: 'POST', body: { title: draft.title.trim(), sourceText: draft.sourceText } })
          setDraft({ title: '', sourceText: '' })
          setCreating(false)
          reqs.reload()
          setNotice({ text: '已新增，可在待澄清箱继续处理。', tone: 'ok' })
        } catch (error) {
          setNotice({ text: error.message, tone: 'error' })
        } finally {
          setBusy('')
        }
      }

      function row(item) {
        return h('div', { key: item.id, style: Object.assign({}, card, { padding: '10px 12px' }) }, [
          h('div', { key: 'h', style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' } }, [
            h('code', { key: 'c', style: { fontSize: T.font.meta, color: C.sub, minWidth: 118 } }, item.code || '待澄清'),
            h(Chip, { key: 's', tone: statusTone(item.status) }, item.status),
            h('span', { key: 't', style: { flex: 1, minWidth: 200, fontSize: T.font.body } }, item.title),
            h('span', { key: 'p', style: { fontSize: T.font.meta, color: C.sub } }, item.priority ? item.priority.grade || '' : ''),
            h('span', { key: 'i', style: { fontSize: T.font.meta, color: C.sub } }, item.iterationName || '未排期'),
            h(Btn, { key: 'm', small: true, onClick: () => onManage(item.id) }, '需求管理'),
            h(Btn, { key: 'd', small: true, onClick: () => onDetail(item.id) }, '详情'),
          ]),
        ])
      }

      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: T.space.md } }, [
        h('div', { key: 'bar', style: { display: 'flex', alignItems: 'center', gap: T.space.sm, flexWrap: 'wrap' } }, [
          h('input', { key: 'k', placeholder: '搜索标题/编号', value: keyword, onChange: (e) => setKeyword(e.target.value), style: Object.assign({ width: 220 }, inputCss) }),
          h('select', { key: 's', value: status, onChange: (e) => setStatus(e.target.value), style: inputCss },
            [''].concat(STATUS_NAMES).map((name) => h('option', { key: name || 'all', value: name }, name || '全部状态'))),
          h('select', { key: 'i', value: iterationId, onChange: (e) => setIterationId(e.target.value), style: inputCss },
            [h('option', { key: 'all', value: '' }, '全部迭代')].concat(iterationOptions.map((it) => h('option', { key: it.id, value: it.id }, it.name)))),
          h('span', { key: 'sp', style: { flex: 1 } }),
          h(Btn, { key: 'n', tone: 'primary', onClick: () => { setNotice(null); setCreating(true) } }, '新增需求'),
        ]),
        notice ? h(Notice, { key: 'n', text: notice.text, tone: notice.tone, onClose: () => setNotice(null) }) : null,
        reqs.error ? h(Notice, { key: 'e', text: reqs.error, tone: 'error' }) : null,
        !reqs.data ? h(Spinner, { key: 'l' }) : rows.length === 0
          ? h(Empty, { key: 'e', text: '没有匹配的需求' })
          : h('div', { key: 'rows', style: { display: 'flex', flexDirection: 'column', gap: T.space.sm } },
              slicePage(rows, poolPage).map(row).concat([h(Pager, { key: 'pg', page: poolPage, total: rows.length, onChange: setPoolPage })])),
        creating
          ? h(Modal, {
              key: 'modal',
              title: '新增需求',
              onClose: () => setCreating(false),
              footer: [
                h(Btn, { key: 'c', onClick: () => setCreating(false) }, '取消'),
                h(Btn, { key: 'k', tone: 'primary', busy: busy === 'create', onClick: create }, '确认新增'),
              ],
            }, [
              h(Field, { key: 't', label: '标题' }, h('input', {
                value: draft.title,
                onChange: (event) => setDraft((prev) => ({ ...prev, title: event.target.value })),
                style: Object.assign({ width: '100%' }, inputCss),
              })),
              h(Field, { key: 's', label: '原始材料（可选）' }, h('textarea', {
                rows: 5,
                value: draft.sourceText,
                onChange: (event) => setDraft((prev) => ({ ...prev, sourceText: event.target.value })),
                style: Object.assign({ width: '100%' }, inputCss),
              })),
            ])
          : null,
      ])
    }

    // Read-only dossier: everything the requirement accumulated, one page.
    function DossierPage({ requirementId, onBack, onManage }) {
      const data = useApi(requirementId ? '/requirements/' + requirementId + '/dossier' : '')
      const [preview, setPreview] = useState(null)
      const [busy, setBusy] = useState('')
      async function openPreview(url, label) {
        setBusy('preview')
        try {
          const response = await fetch(API + url, { credentials: 'include', cache: 'no-store', headers: { 'x-pmdesk-role': actRole } })
          if (!response.ok) throw new Error('预览失败：' + response.status)
          setPreview({ label, html: await response.text() })
        } catch (error) {
          setPreview({ label, html: '<p>' + error.message + '</p>' })
        } finally {
          setBusy('')
        }
      }
      if (data.error) return h('div', { style: { padding: 16 } }, h(Notice, { text: data.error, tone: 'error' }))
      if (!data.data) return h('div', { style: { padding: 16, color: C.sub } }, '加载中…')
      const d = data.data
      const r = d.requirement
      const clar = d.clarification || {}
      const requester = d.requester || {}
      const analysis = d.analysis ? d.analysis.analysis || {} : null
      const kv = (rows) => h('div', { style: { display: 'grid', gridTemplateColumns: '120px 1fr', gap: '6px 12px', fontSize: T.font.body } },
        rows.filter((row) => row[1] != null && row[1] !== '').map((row, index) => [
          h('span', { key: 'k' + index, style: { color: C.sub, fontSize: T.font.small } }, row[0]),
          h('span', { key: 'v' + index }, String(row[1])),
        ]))
      const functions = analysis && Array.isArray(analysis.functions) ? analysis.functions : []
      const rules = analysis && Array.isArray(analysis.rules) ? analysis.rules : []
      const prototypes = d.prototypes || []
      const pages = prototypes.length ? prototypes[0].pages || [] : []
      return h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: T.space.lg, alignItems: 'start' } }, [
        h('div', { key: 'head', style: { display: 'flex', alignItems: 'center', gap: T.space.sm, flexWrap: 'wrap', gridColumn: '1 / -1' } }, [
          h(Btn, { key: 'b', small: true, onClick: onBack }, '← 返回'),
          h('h2', { key: 't', style: { fontSize: T.font.page, fontWeight: 600, margin: 0 } }, r.title),
          h('code', { key: 'c', style: { fontSize: T.font.meta, color: C.sub } }, r.code || '未编号'),
          h(Chip, { key: 's', tone: statusTone(r.status) }, r.status),
          h('span', { key: 'sp', style: { flex: 1 } }),
          h(Btn, { key: 'm', small: true, tone: 'primary', onClick: onManage }, '进入需求管理'),
        ]),
        preview
          ? h(Modal, { key: 'pv', title: preview.label, wide: true, onClose: () => setPreview(null) }, [
              h('div', { key: 'h', style: { maxHeight: '70vh', overflow: 'auto', background: '#fff', borderRadius: 10, padding: 12 }, dangerouslySetInnerHTML: { __html: preview.html } }),
            ])
          : null,
        h('div', { key: 'basic', style: card }, [
          h('h3', { key: 't', style: { fontSize: T.font.sub, margin: '0 0 10px' } }, '基本信息'),
          kv([
            ['编号', r.code || '未编号'],
            ['状态', d.basic.statusLabel],
          ['环节', (d.status && (d.status.stageLabel || d.status.stage)) || '—'],
            ['优先级', (d.basic.priority || {}).grade || '未评分'],
            ['所属迭代', d.basic.iterationId || '未排期'],
            ['提出人', [requester.enterprise, requester.department, requester.name].filter(Boolean).join(' / ')],
            ['涉及应用', (d.involvedApps || []).map((item) => item.name + (item.confidence ? '（' + item.confidence + '）' : '')).join('、')],
            ['创建时间', fmt(d.basic.createdAt)],
            ['更新时间', fmt(d.basic.updatedAt)],
          ]),
        ]),
        h('div', { key: 'clar', style: card }, [
          h('h3', { key: 't', style: { fontSize: T.font.sub, margin: '0 0 10px' } }, '需求澄清'),
          kv([
            ['角色', clar.roles],
            ['目标', clar.goal],
            ['范围', clar.scope],
            ['边界', clar.boundary],
            ['验收口径', clar.acceptance],
            ['提出方', [requester.enterprise, requester.department, requester.name, requester.levelText || requester.level].filter(Boolean).join(' / ')],
          ]),
        ]),
        h('div', { key: 'sub', style: card }, [
          h('h3', { key: 't', style: { fontSize: T.font.sub, margin: '0 0 10px' } }, '提交方与四类人员'),
          kv([
            ['提交方', [d.submitter && d.submitter.enterprise, d.submitter && d.submitter.department, d.submitter && d.submitter.name, d.submitter && d.submitter.position].filter(Boolean).join(' / ') || '—'],
            ['产品经理', (d.roles && d.roles.pm) || '—'],
            ['技术负责人', (d.roles && d.roles.tech) || '—'],
            ['测试负责人', (d.roles && d.roles.test) || '—'],
            ['实施负责人', (d.roles && d.roles.implement) || '—'],
          ]),
        ]),
        h('div', { key: 'fn', style: card }, [
          h('h3', { key: 't', style: { fontSize: T.font.sub, margin: '0 0 10px' } }, '功能点与文档（' + (d.functions || []).length + '）'),
          (d.functions || []).length
            ? h('div', { key: 'l', style: { display: 'flex', flexDirection: 'column', gap: 6, fontSize: T.font.body } },
                (d.functions || []).map((fn) => {
                  const docs = (d.functionDocs || []).filter((doc) => doc.function_id === fn.id)
                  return h('div', { key: fn.id, style: { display: 'flex', gap: 8 } }, [
                    h('span', { key: 'c', style: { color: C.sub, fontFamily: 'ui-monospace, monospace', fontSize: T.font.small } }, fn.id),
                    h('span', { key: 'n', style: { flex: 1 } }, fn.name),
                    h('span', { key: 'd', style: { color: C.sub, fontSize: T.font.small } }, docs.length ? docs.map((doc) => doc.doc_kind).join('、') : '未关联文档'),
                  ])
                }))
            : h(Empty, { key: 'e', text: '还没有功能点（在会话里让模型生成分析时一并产出）' }),
        ]),
        h('div', { key: 'an', style: Object.assign({}, card, { gridColumn: '1 / -1' }) }, [
          h('h3', { key: 't', style: { fontSize: T.font.sub, margin: '0 0 10px' } }, '需求分析' + (d.analysis ? ' · V' + d.analysis.version : '')),
          analysis
            ? h('div', { key: 'b', style: { display: 'flex', flexDirection: 'column', gap: 8, fontSize: T.font.body } }, [
                h('div', { key: 'd', style: { whiteSpace: 'pre-wrap' } }, analysis.description || '（无描述）'),
                h('div', { key: 'f' }, '功能：' + (functions.length ? functions.map((fn) => (typeof fn === 'string' ? fn : fn.name)).join('、') : '—')),
                h('div', { key: 'r' }, '规则：' + (rules.length ? rules.map((rule) => (typeof rule === 'string' ? rule : rule.name || rule.rule)).join('；') : '—')),
                h('div', { key: 'i' }, '集成：' + (analysis.integration || '—')),
                h('div', { key: 'a' }, '验收：' + (analysis.acceptance || '—')),
              ])
            : h(Empty, { key: 'e', text: '还没有分析版本' }),
        ]),
        h('div', { key: 'flow', style: card }, [
          h('h3', { key: 't', style: { fontSize: T.font.sub, margin: '0 0 10px' } }, '流程图（' + (d.flowcharts || []).length + '）'),
          (d.flowcharts || []).length
            ? h('div', { key: 'l', style: { display: 'flex', flexDirection: 'column', gap: 6 } },
                (d.flowcharts || []).map((item) => h('div', { key: item.id, style: { display: 'flex', gap: 8, alignItems: 'center', fontSize: T.font.body } }, [
                  h('span', { key: 'n', style: { flex: 1 } }, item.renderer + ' · 分析版本 V' + item.analysisVersion),
                  h(Btn, { key: 'v', small: true, busy: busy === 'preview', onClick: () => openPreview('/flowcharts/' + item.id + '/html', '流程图') }, '预览'),
                ])))
            : h(Empty, { key: 'e', text: '还没有流程图' }),
        ]),
        h('div', { key: 'proto', style: card }, [
          h('h3', { key: 't', style: { fontSize: T.font.sub, margin: '0 0 10px' } }, '界面原型' + (prototypes.length ? ' · V' + prototypes[0].version + ' · ' + prototypes[0].status : '')),
          pages.length
            ? h('div', { key: 'l', style: { display: 'flex', flexDirection: 'column', gap: 6 } },
                pages.map((page, index) => h('div', { key: index, style: { display: 'flex', gap: 8, alignItems: 'center', fontSize: T.font.body } }, [
                  h('span', { key: 'n', style: { flex: 1 } }, page.name || '第 ' + (index + 1) + ' 页'),
                  h(Btn, { key: 'v', small: true, busy: busy === 'preview', onClick: () => openPreview('/prototypes/' + prototypes[0].id + '/html?page=' + index, page.name || '原型') }, '预览'),
                ])))
            : h(Empty, { key: 'e', text: '还没有界面原型' }),
        ]),
        h('div', { key: 'files', style: card }, [
          h('h3', { key: 't', style: { fontSize: T.font.sub, margin: '0 0 10px' } }, '产物文件（DSH 侧栏预览）'),
          h(OutputsCard, {
            key: 'o',
            detail: d,
            compact: false,
            onError: (message) => setPreview({ label: '侧栏预览', html: '<p>' + message + '</p>' }),
          }),
        ]),
        h('div', { key: 'log', style: card }, [
          h('h3', { key: 't', style: { fontSize: T.font.sub, margin: '0 0 10px' } }, '操作日志（' + (d.events || []).length + '）'),
          h('div', { key: 'l', style: { display: 'flex', flexDirection: 'column', gap: 4, fontSize: T.font.small, maxHeight: 260, overflow: 'auto' } },
            (d.events || []).map((event) => h('div', { key: event.id, style: { display: 'flex', gap: 8 } }, [
              h('span', { key: 't', style: { color: C.sub, minWidth: 140 } }, fmt(event.at)),
              h(Chip, { key: 'ty', tone: C.idle }, event.type),
              h('span', { key: 'm', style: { flex: 1 } }, event.message || ''),
            ]))),
        ]),
      ])
    }


    /**
     * Keep one broken panel from blanking the whole surface: show the error and a retry.
     */
    class Boundary extends React.Component {
      constructor(props) {
        super(props)
        this.state = { error: null }
      }

      static getDerivedStateFromError(error) {
        return { error }
      }

      componentDidCatch(error, info) {
        try {
          console.error('[pmdesk] panel crashed', error, info)
        } catch (ignored) { /* the console may be unavailable */ }
      }

      render() {
        if (!this.state.error) return this.props.children
        const error = this.state.error
        return h('div', { style: { padding: 16, display: 'flex', flexDirection: 'column', gap: 8 } }, [
          h('strong', { key: 't', style: { color: C.err } }, 'Pmdesk 面板渲染出错'),
          h('pre', { key: 's', style: { whiteSpace: 'pre-wrap', fontSize: 11, color: C.sub, margin: 0 } },
            String((error && error.stack) || error)),
          h('div', { key: 'a' }, h(Btn, { onClick: () => this.setState({ error: null }) }, '重试')),
        ])
      }
    }

    function guard(Component) {
      return function Guarded(props) {
        return h(Boundary, null, h(Component, props))
      }
    }

    function Workbench() {
      usePalette()
      const projects = useApi('/projects?includeArchived=1')
      const health = useApi('/health')
      const [projectId, setProjectId] = useLocal('pmdesk.projectId', '')
      const [section, setSection] = useLocal('pmdesk.section', 'workbench')
      const [role, setRole] = useLocal('pmdesk.role', 'pm')
      const [view, setView] = useState(null)
      const [showProjects, setShowProjects] = useState(false)
      const [menu, setMenu] = useState(false)
      const [notice, setNotice] = useState(null)
      const [tick, setTick] = useState(0)
      const rootRef = useRef(null)
      const [fitHeight, setFitHeight] = useState(0)

      // The Host panel that owns `main[pmdesk]` has an auto-height wrapper, so a
      // percentage height resolves to "auto" and nothing below can pin the header.
      // Measure the viewport instead: the panel starts at the root's top offset and
      // must end at the window bottom.
      useEffect(() => {
        let frame = 0
        const measure = () => {
          const el = rootRef.current
          if (!el) return
          const top = el.getBoundingClientRect().top
          const next = Math.max(360, Math.round(window.innerHeight - top))
          setFitHeight((previous) => (Math.abs(previous - next) > 1 ? next : previous))
        }
        const schedule = () => {
          cancelAnimationFrame(frame)
          frame = requestAnimationFrame(measure)
        }
        schedule()
        window.addEventListener('resize', schedule)
        const timer = setTimeout(schedule, 120)
        return () => {
          cancelAnimationFrame(frame)
          clearTimeout(timer)
          window.removeEventListener('resize', schedule)
        }
      }, [])
      useEffect(() => { setActRole(role) }, [role])
      useEffect(() => {
        if (!projectId && projects.data && projects.data.projects.length) setProjectId(projects.data.projects[0].id)
      }, [projects.data, projectId])
      useEffect(() => { announce = (text, tone) => setNotice({ text, tone: tone || 'ok' }) }, [])

      const project = useApi(projectId ? '/projects/' + projectId : '')
      const current = project.data ? project.data.project : null

      function refreshAll() {
        projects.reload()
        if (project.reload) project.reload()
        setTick((value) => value + 1)
      }
      function pickProject(id) {
        if (id === '__new__') { setShowProjects(true); setMenu(false); return }
        setProjectId(id)
        setShowProjects(false)
        setView(null)
        setSection('workbench')
      }
      function openManage(id) { setNotice(null); setView({ mode: 'manage', id }) }
      function openDossier(id) { setNotice(null); setView({ mode: 'dossier', id }) }

      const tabs = [
        { key: 'workbench', label: 'PM 工作台' },
        { key: 'clarify', label: '需求澄清' },
        { key: 'pool', label: '需求池' },
        { key: 'iterations', label: '迭代' },
        { key: 'deliverables', label: '输出物' },
        { key: 'settings', label: '设置' },
      ]
      const dataDir = health.data && health.data.dataDir ? health.data.dataDir : 'C:\\Users\\5\\.dsh\\pmdesk'
      const version = health.data && health.data.version ? health.data.version : 1

      const refreshIcon = h('svg', { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true' }, [
        h('path', { key: 'a', d: 'M13 8a5 5 0 1 1-1.6-3.7', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round' }),
        h('path', { key: 'b', d: 'M13 2.5V5h-2.5', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round', strokeLinejoin: 'round' }),
      ])

      const listBody = section === 'workbench'
        ? h(OverviewPanel, { key: 'ov', projectId, tick })
        : section === 'clarify'
          ? h(ClarifyPage, { key: 'cl', projectId, onManage: openManage })
          : section === 'pool'
            ? h(PoolPage, { key: 'pl', projectId, onManage: openManage, onDetail: openDossier })
            : section === 'iterations'
              ? h(IterationsPanel, { key: 'it', projectId, onOpenIteration: (id) => setView({ mode: 'iteration', id }), onOpenPlan: (id) => setView({ mode: 'iteration-plan', id }) })
              : section === 'deliverables'
                ? h(DeliverablesPanel, { key: 'dl', projectId })
                : h(SettingsHome, { key: 'st', projectId, onRefresh: refreshAll })

      const body = view && view.mode === 'iteration-plan'
        ? h(IterationPlanPage, { key: 'itp', iterationId: view.id, projectId, onBack: () => setView({ mode: 'iteration', id: view.id }) })
        : view && view.mode === 'iteration'
        ? h(IterationDetailPage, { key: 'itd', iterationId: view.id, projectId, onBack: () => setView(null), onPlan: () => setView({ mode: 'iteration-plan', id: view.id }) })
        : view && view.mode === 'dossier'
        ? h(DossierPage, { key: 'ds', requirementId: view.id, onBack: () => setView(null), onManage: () => openManage(view.id) })
        : view && view.mode === 'manage'
          ? h(RequirementWorkspace, { key: 'mg', requirementId: view.id, role, setRole, onBack: () => setView(null), onDossier: () => openDossier(view.id) })
          : h('div', { key: 'list', style: { display: 'flex', flexDirection: 'column', gap: T.space.lg } }, [
              current
                ? h('div', { key: 'title', style: { display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap' } }, [
                    h('h2', { key: 'n', style: { fontSize: T.font.page, fontWeight: 600, margin: 0 } }, current.name),
                    h('code', { key: 'c', style: { fontSize: T.font.meta, color: C.sub } }, current.code),
                    current.status === 'archived' ? h(Chip, { key: 'a', tone: C.idle }, '已归档') : null,
                  ])
                : null,
              showProjects || !projectId
                ? h('div', { key: 'projects', style: card }, [
                    h('div', { key: 'h', style: { display: 'flex', alignItems: 'center', marginBottom: T.space.md } }, [
                      h('strong', { key: 't', style: { fontSize: T.font.sub } }, '项目'),
                      h('span', { key: 'sp', style: { flex: 1 } }),
                      h(Btn, { key: 'c', small: true, onClick: () => setShowProjects(false) }, '收起'),
                    ]),
                    h(ProjectsPanel, {
                      key: 'p',
                      projectId,
                      onPick: (id) => { setProjectId(id); setShowProjects(false); setSection('workbench') },
                      onRefresh: refreshAll,
                    }),
                  ])
                : null,
              projectId && !showProjects ? listBody : null,
            ])

      const bodyHidden = Boolean(view && view.mode === 'manage')
      return h('div', { ref: rootRef, style: { height: fitHeight || '100%', minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden', background: C.bg, color: C.text, fontSize: T.font.body } }, [
        h('header', {
          key: 'head',
          style: {
            height: T.topbar,
            borderBottom: '1px solid ' + C.border,
            background: C.layer1,
            flexShrink: 0,
          },
        }, [
          h('div', {
            key: 'bar',
            style: {
              width: '100%',
              maxWidth: T.contentMax,
              margin: '0 auto',
              boxSizing: 'border-box',
              padding: '0 ' + T.space.xl + 'px',
              height: '100%',
              display: 'flex',
              alignItems: 'center',
              gap: T.space.lg,
            },
          }, [
          h('div', { key: 'tabs', style: { display: 'flex', flexShrink: 0, minWidth: 0 } }, [
            h(SegmentedTabs, { items: tabs, value: section, onChange: (next) => { setSection(next); setView(null) } }),
          ]),
          h('span', { key: 'sp', style: { flex: 1 } }),
          h('div', { key: 'right', style: { display: 'flex', alignItems: 'center', gap: T.space.sm, flexShrink: 0, position: 'relative' } }, [
            projects.data
              ? h('label', {
                  key: 'p',
                  title: '切换项目',
                  style: {
                    display: 'inline-flex', alignItems: 'center', gap: 4, height: T.control.button,
                    padding: '0 8px 0 12px', borderRadius: T.radius.pill, border: '1px solid ' + C.border,
                    background: C.layer1, color: C.text,
                  },
                }, [
                  h('select', {
                    key: 's',
                    value: projectId,
                    onChange: (e) => pickProject(e.target.value),
                    style: {
                      appearance: 'none', border: 'none', outline: 'none', background: 'transparent',
                      color: C.text, fontSize: T.font.body, maxWidth: 200, height: T.control.button - 2, cursor: 'pointer',
                    },
                  }, [h('option', { key: '', value: '' }, '选择项目')]
                    .concat((projects.data.projects || []).map((item) => h('option', { key: item.id, value: item.id }, item.name + ' · ' + item.code)))
                    .concat([h('option', { key: '__new__', value: '__new__' }, '＋ 新建项目')])),
                  h('svg', { key: 'c', width: 12, height: 12, viewBox: '0 0 12 12', fill: 'none', 'aria-hidden': 'true' },
                    h('path', { d: 'M3 4.5 6 7.5 9 4.5', stroke: C.sub, strokeWidth: 1.2, strokeLinecap: 'round', strokeLinejoin: 'round' })),
                ])
              : null,
            h('button', {
              key: 'refresh',
              type: 'button',
              title: '刷新',
              'aria-label': '刷新',
              onClick: refreshAll,
              style: {
                width: T.control.icon, height: T.control.icon, display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                border: '1px solid ' + C.border, borderRadius: '50%', background: C.layer1, color: C.text, cursor: 'pointer',
              },
            }, refreshIcon),
            h('button', {
              key: 'avatar',
              type: 'button',
              title: '个人中心',
              'aria-label': '个人中心',
              onClick: () => setMenu((prev) => !prev),
              style: {
                display: 'inline-flex', alignItems: 'center', gap: 6, height: T.control.button,
                padding: '0 10px 0 4px', borderRadius: T.radius.pill, border: '1px solid ' + C.border,
                background: C.layer1, color: C.text, cursor: 'pointer', fontSize: T.font.body,
              },
            }, [
              h('span', {
                key: 'a',
                style: {
                  width: T.control.avatar, height: T.control.avatar, borderRadius: '50%',
                  background: C.layer2, color: C.text, display: 'inline-flex', alignItems: 'center',
                  justifyContent: 'center', fontSize: T.font.meta, fontWeight: 600,
                },
              }, role.slice(0, 1).toUpperCase()),
              h('span', { key: 'r', style: { fontSize: T.font.small, color: C.sub } }, role),
            ]),
            menu
              ? h('div', {
                  key: 'menu',
                  style: Object.assign({}, card, {
                    position: 'absolute', top: T.topbar - 8, right: 0, width: 240, padding: 10, zIndex: 20, boxShadow: T.shadow.float,
                  }),
                }, [
                  h('div', { key: 'id', style: { fontSize: T.font.small, color: C.sub, marginBottom: 8 } },
                    '本机用户 · ' + (health.data && health.data.user ? health.data.user.title : '产品经理')),
                  h('div', { key: 'r', style: { display: 'flex', flexDirection: 'column', gap: 2, marginBottom: 8 } },
                    ['pm', 'reviewer', 'developer', 'admin'].map((item) => h('button', {
                      key: item,
                      type: 'button',
                      onClick: () => { setRole(item); setMenu(false) },
                      style: {
                        display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '6px 8px',
                        borderRadius: T.radius.chip, border: 'none', background: item === role ? C.layer2 : 'transparent',
                        color: C.text, cursor: 'pointer', fontSize: T.font.body,
                      },
                    }, [h('span', { key: 'l' }, item), item === role ? h('span', { key: 'c', style: { color: C.sub } }, '当前') : null]))),
                  h('div', { key: 'd', style: { borderTop: '1px solid ' + C.border, paddingTop: 8, fontSize: T.font.meta, color: C.sub, wordBreak: 'break-all' } },
                    '数据目录：' + dataDir),
                  h('div', { key: 'a', style: { marginTop: 4, fontSize: T.font.meta, color: C.sub } },
                    'Pmdesk 插件 v' + version + ' · 权限由内核校验'),
                ])
              : null,
          ]),
          ]),
        ]),
        h('div', { key: 'body', style: Object.assign({ flex: 1, minHeight: 0, overflow: bodyHidden ? 'hidden' : 'auto', background: C.bg }, bodyHidden ? {} : dotGrid()) }, [
          h('div', {
            key: 'inner',
            style: bodyHidden
              ? { width: '100%', maxWidth: T.contentMax, margin: '0 auto', height: '100%', minHeight: 0, boxSizing: 'border-box', padding: 16, display: 'flex', flexDirection: 'column', overflow: 'hidden' }
              : { maxWidth: T.contentMax, margin: '0 auto', padding: T.space.page, display: 'flex', flexDirection: 'column', gap: T.space.lg },
          }, [
            notice ? h(Notice, { key: 'n', text: notice.text, tone: notice.tone, onClose: () => setNotice(null) }) : null,
            !projectId && !showProjects ? h(Empty, { key: 'e', text: '先选择一个项目，或点「＋ 新建项目」创建一个。' }) : null,
            projectId || showProjects ? body : null,
          ]),
        ]),
      ])
    }

    function Icon({ size }) {
      const s = size || 16
      return h(
        'svg',
        { width: s, height: s, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true' },
        h('path', {
          d: 'M2.5 3.5h11v3h-11zM2.5 8.5h6.5v4h-6.5zM10.5 8.5h3v4h-3z',
          stroke: 'currentColor',
          strokeWidth: 1.2,
          strokeLinejoin: 'round',
        }),
      )
    }

    function ProposalToolView(props) {
      usePalette()
      const { phase, block } = props
      const payload = block && block.payload ? block.payload : null
      const value = payload && payload.value ? payload.value : null
      const args = payload && payload.arguments ? payload.arguments : null
      const [armed, setArmed] = useState(false)
      const [busy, setBusy] = useState('')
      const [result, setResult] = useState('')
      const proposalId = value && value.proposalId ? value.proposalId : ''
      const pending = Boolean(proposalId) && (!value.status || value.status === 'pending') && !result

      async function decide(kind) {
        if (!proposalId) return
        setBusy(kind)
        try {
          await api('/proposals/' + proposalId + (kind === 'apply' ? '/apply' : '/discard'), {
            method: 'POST',
            body: {},
          })
          setResult(kind === 'apply' ? '已确认写入' : '已放弃，未产生变更')
          setArmed(false)
        } catch (error) {
          setResult(error.message)
        } finally {
          setBusy('')
        }
      }

      return h(
        'div',
        { style: Object.assign({}, card, { margin: '4px 0' }) },
        [
          h('div', { key: 'head', style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } }, [
            h('strong', { key: 't', style: { fontSize: 12 } }, 'Pmdesk 提案'),
            h(Chip, { key: 'p', tone: C.brand }, phase || 'call'),
            args && args.action ? h(Chip, { key: 'a', tone: C.warn }, args.action) : null,
            value && value.status ? h(Chip, { key: 's', tone: C.idle }, value.status) : null,
          ]),
          value
            ? h('div', { key: 'body', style: { fontSize: 12, marginTop: 6 } }, [
                h('div', { key: 'id', style: { color: C.sub } }, value.proposalId || ''),
                h('div', { key: 'sum', style: { marginTop: 2 } }, value.summary || ''),
              ])
            : h('div', { key: 'wait', style: { fontSize: 12, color: C.sub, marginTop: 6 } }, '等待工具返回提案…'),
          result
            ? h('div', { key: 'res', style: { fontSize: 11, color: C.ok, marginTop: 6 } }, result)
            : pending
              ? armed
                ? h('div', { key: 'ops', style: { display: 'flex', gap: 8, marginTop: 8, justifyContent: 'flex-end', alignItems: 'center' } }, [
                    h('span', { key: 'w', style: { fontSize: 11, color: C.warn, marginRight: 'auto' } }, '确认后立即写入，不可撤销。'),
                    h(Btn, { key: 'c', onClick: () => setArmed(false) }, '取消'),
                    h(Btn, { key: 'a', tone: 'primary', busy: busy === 'apply', onClick: () => decide('apply') }, '确认写入'),
                  ])
                : h('div', { key: 'ops', style: { display: 'flex', gap: 8, marginTop: 8, justifyContent: 'flex-end' } }, [
                    h(Btn, { key: 'd', busy: busy === 'discard', onClick: () => decide('discard') }, '放弃'),
                    h(Btn, { key: 'a', tone: 'primary', onClick: () => setArmed(true) }, '确认写入'),
                  ])
              : null,
        ],
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        host = ctx
        resolveSidebarRight(ctx)

        // Follow the theme the user picks in DSH (`theme` service; the same
        // idiom dshmarket uses). Optional: without it the light palette stays.
        let theme = null
        try {
          theme = ctx.theme
        } catch (error) {
          theme = null
        }
        if (!theme) {
          try {
            theme = ctx.get('theme')
          } catch (error) {
            theme = null
          }
        }
        if (theme && typeof theme.getTheme === 'function') {
          const sync = () => {
            try {
              const snapshot = theme.getTheme()
              setPaletteByScheme(snapshot && snapshot.active && snapshot.active.colorScheme)
            } catch (error) {
              /* keep the current palette */
            }
          }
          sync()
          ctx.on('theme/change', sync)
        }
        ctx.slots.inject('main', () =>
          ctx.slots.register({ name: 'main', key: PANEL_ID, label: 'Pmdesk' }, guard(Workbench)),
        )
        ctx.slots.inject('sidebar.panellist', () =>
          ctx.slots.register({ name: 'sidebar.panellist', id: PANEL_ID, order: 20, label: 'Pmdesk' }, Icon),
        )
        ctx.slots.inject('settings.section', () =>
          ctx.slots.register({ name: 'settings.section', id: PANEL_ID, order: 40, label: 'Pmdesk 技能库' }, guard(SettingsSkills)),
        )
        ctx.slots.inject('tool.call.toolview', () =>
          ctx.slots.register({ name: 'tool.call.toolview', key: 'pmdesk_propose_action' }, guard(ProposalToolView)),
        )
      },
    }
  },
})
