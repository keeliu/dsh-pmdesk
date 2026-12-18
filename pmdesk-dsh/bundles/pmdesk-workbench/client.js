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
    /** 工作台依赖的最小内核接口契约版本；低于它时全屏提示升级。 */
    const MIN_API_VERSION = 12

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
      // The right sidebar can register after this plugin, so a cached failure
      // must not disable preview for the rest of the session.
      if (sidebarRight && typeof sidebarRight.openResource === 'function') return sidebarRight
      try {
        const fresh = ctx && (ctx.sidebarRight || ctx.get('sidebarRight'))
        if (fresh && typeof fresh.openResource === 'function') sidebarRight = fresh
      } catch (error) {
        /* service not ready yet */
      }
      return sidebarRight && typeof sidebarRight.openResource === 'function' ? sidebarRight : null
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
     * The Sidebar renders for exactly one session; the workbench is a global
     * panel, so a resource for another session cannot be claimed until that
     * session is mounted in the host. `mounted` may be a store, a getter or a
     * plain value depending on the host build.
     */
    function sidebarMountedSession() {
      const service = resolveSidebarRight(host)
      const mounted = service && service.mounted
      if (mounted == null) return null
      try {
        if (typeof mounted === 'function') return mounted() || null
        if (typeof mounted.getSnapshot === 'function') return mounted.getSnapshot() || null
        if (typeof mounted === 'string') return mounted
      } catch (error) {
        return null
      }
      return null
    }

    function openResourceNow(sessionId, relPath) {
      const service = resolveSidebarRight(host)
      if (!service) return { ok: false, reason: '宿主未提供右侧栏' }
      if (!sessionId || !relPath) return { ok: false, reason: '尚未绑定会话' }
      try {
        service.openResource(sessionFileAddress(sessionId, relPath))
        return { ok: true }
      } catch (error) {
        return { ok: false, reason: '侧栏未接受该地址：' + ((error && error.message) || error) }
      }
    }

    async function waitForSidebar(sessionId, timeoutMs) {
      const deadline = Date.now() + (timeoutMs || 4000)
      while (Date.now() < deadline) {
        if (sidebarMountedSession() === sessionId) return true
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
      return sidebarMountedSession() === sessionId
    }

    /**
     * Open one artifact in the DSH right Sidebar. When another session owns the
     * sidebar, switch the host to the bound session first and wait for it to
     * mount; switching leaves the workbench panel, which is a host constraint.
     */
    async function openArtifactInSidebar(sessionId, relPath) {
      if (!sessionId || !relPath) return { ok: false, reason: '尚未绑定会话，无法在侧栏打开' }
      const service = resolveSidebarRight(host)
      if (!service) return { ok: false, reason: '宿主未提供右侧栏' }
      const mounted = sidebarMountedSession()
      if (mounted === sessionId) return openResourceNow(sessionId, relPath)
      if (mounted === null) {
        const direct = openResourceNow(sessionId, relPath)
        if (direct.ok) return direct
      }
      const opened = await openHostSession(sessionId)
      if (!opened.ok) return opened
      const ready = await waitForSidebar(sessionId, 4000)
      if (!ready) {
        return { ok: false, reason: '会话已在主栏打开，但右侧栏未在 4 秒内就绪；可稍后重试或直接预览产物' }
      }
      return openResourceNow(sessionId, relPath)
    }

    /**
     * Select a bound session in the host. Sessions created by the kernel may not
     * be in the client list yet; `sessions.select` fails loud for those, so
     * refresh the list once and retry before reporting the reason.
     */
    async function openHostSession(sessionId) {
      const sessions = host && host.sessions
      if (!sessionId) return { ok: false, reason: '尚未绑定会话' }
      if (!sessions || typeof sessions.open !== 'function') {
        return { ok: false, reason: '当前宿主不支持会话切换' }
      }
      const unknown = (error) => /unknown session/i.test(String((error && error.message) || error))
      try {
        await sessions.open(sessionId)
        return { ok: true }
      } catch (error) {
        if (!unknown(error)) {
          return { ok: false, reason: '打开会话失败：' + ((error && error.message) || error) }
        }
      }
      if (typeof sessions.refresh !== 'function') {
        return { ok: false, reason: '宿主的会话列表尚未包含 ' + sessionId + '，请在左侧会话列表刷新后手动选择。' }
      }
      try {
        await sessions.refresh()
      } catch (error) {
        return { ok: false, reason: '会话列表刷新失败：' + ((error && error.message) || error) }
      }
      try {
        await sessions.open(sessionId)
        return { ok: true }
      } catch (error) {
        return {
          ok: false,
          reason: '宿主会话列表仍不包含 ' + sessionId + '；请在左侧会话列表刷新后手动选择，或点「换绑」重新绑定。',
        }
      }
    }

    /**
     * Third-party preview providers (`@deepseek-ai/dsh-better-sidebar` and the
     * like). Registered through `registerPreviewProvider`; each gets
     * `{ sessionId, relPath, mime, title, url }` and returns true when it took
     * the file. They only run after the built-in sidebar declined.
     */
    const previewProviders = []
    function registerPreviewProvider(provider) {
      if (!provider || typeof provider.open !== 'function') return () => {}
      previewProviders.push(provider)
      return () => {
        const index = previewProviders.indexOf(provider)
        if (index >= 0) previewProviders.splice(index, 1)
      }
    }

    /**
     * Resolution order: DSH right Sidebar → third-party provider → new tab.
     * `strict` callers (artifact cards) skip the tab fallback so the UI can show
     * the real reason instead of silently opening a browser tab.
     */
    async function pmdeskPreview(request, options) {
      const target = await openArtifactInSidebar(request.sessionId, request.relPath)
      if (target.ok) return 'sidebar'
      for (const provider of previewProviders.slice().reverse()) {
        try {
          if (await provider.open(request)) return provider.id || 'provider'
        } catch (error) {
          /* a broken provider must not block the fallback */
        }
      }
      if (!request.url || (options && options.strict)) return ''
      try {
        window.open(request.url, '_blank', 'noopener')
        return 'download'
      } catch (error) {
        return ''
      }
    }

    /**
     * The Host's loopback HTTP origin. The preview routes only exist there in
     * the desktop shell: the page origin is `dsh-app://app/`, which the sidebar
     * browser refuses, while the Host forwards the same routes to a
     * `http://127.0.0.1:<port>` server the browser tab accepts. Web builds are
     * served over HTTP already, so the page origin is the Host origin.
     */
    function hostHttpOrigin() {
      if (typeof location !== 'undefined' && /^https?:$/.test(location.protocol)) return location.origin
      try {
        const base = globalThis.__DSH_TRANSPORT__ && globalThis.__DSH_TRANSPORT__.streamBaseUrl
        if (base) {
          const url = new URL(base)
          if (url.protocol === 'http:' || url.protocol === 'https:') return url.origin
        }
      } catch (error) {
        /* transport global absent or malformed */
      }
      return ''
    }

    function sidebarRightTabs() {
      try {
        return host && (host.sidebarRightTabs || (host.get && host.get('sidebarRightTabs'))) || null
      } catch (error) {
        return null
      }
    }

    /**
     * Preview in a separate page. The desktop shell denies `window.open` but
     * hands every absolute http(s) URL to the system browser, and a relative
     * `dsh-app://app/...` URL is dropped silently, so the URL must carry the
     * Host's loopback origin. The Host's own browser tab is tried first for
     * hosts that have a session on screen; the system browser is the fallback.
     */
    function openPreview(path) {
      const origin = hostHttpOrigin()
      if (!origin) {
        try { window.alert('无法打开预览：宿主未提供 HTTP 预览地址') } catch (error) { /* alert unavailable */ }
        return ''
      }
      const url = origin + API + path + (path.includes('?') ? '&' : '?') + 'embed=1'
      const service = resolveSidebarRight(host)
      const tabs = sidebarRightTabs()
      const browserTab = tabs && typeof tabs.get === 'function' ? tabs.get('browser') : undefined
      if (service && typeof service.openTab === 'function' && browserTab !== undefined) {
        try {
          service.openTab('browser', { params: { url } })
          return 'sidebar'
        } catch (error) {
          /* no session on screen or the tab type refused; fall through */
        }
      }
      const win = window.open(url, '_blank', 'noopener')
      if (win) return 'window'
      // The desktop window-open handler opens http(s) externally and reports
      // denial, so a null handle is success there; only a web build can block.
      if (typeof location !== 'undefined' && location.protocol === 'dsh-app:') return 'external'
      try { window.alert('无法打开预览：浏览器拦截了新窗口，请允许弹窗后重试') } catch (error) { /* alert unavailable */ }
      return ''
    }

    /** Relative API path → absolute URL the desktop page can actually load. */
    function absoluteHostUrl(path) {
      const value = String(path || '')
      if (!value) return ''
      if (/^https?:/i.test(value)) return value
      const origin = hostHttpOrigin()
      return origin ? origin + (value.startsWith('/') ? value : '/' + value) : value
    }

    function previewPathOf(kind, payload) {
      const page = kind === 'prototype' && payload.page !== undefined && payload.page !== null
        ? '?page=' + Number(payload.page)
        : ''
      const annotated = payload.annotated ? (page ? '&' : '?') + 'annotated=1' : ''
      if (kind === 'output') return '/previews/output/' + encodeURIComponent(payload.id) + annotated
      return '/previews/artifact/' + kind + '/' + encodeURIComponent(payload.id) + page + annotated
    }

    const analysisSubLabel = () => ({ fontSize: 11, color: C.sub, fontWeight: 600, margin: '8px 0 2px' })

    function analysisItemName(item) {
      if (typeof item === 'string') return item
      if (!item || typeof item !== 'object') return ''
      return String(item.name || item.rule || item.text || '').trim()
    }

    function analysisItemModule(item) {
      return item && typeof item === 'object' ? String(item.module || '').trim() : ''
    }

    /** Functions, rules and support grouped by module; items without one fall to 「通用」. */
    function analysisModuleGroups(design) {
      const functions = Array.isArray(design && design.functions) ? design.functions : []
      const rules = Array.isArray(design && design.rules) ? design.rules : []
      const support = Array.isArray(design && design.supportFunctions) ? design.supportFunctions : []
      const keys = []
      const push = (name) => { if (name && !keys.includes(name)) keys.push(name) }
      functions.forEach((fn) => push(analysisItemModule(fn) || '通用'))
      rules.forEach((rule) => push(analysisItemModule(rule)))
      support.forEach((item) => push(analysisItemModule(item)))
      if (rules.some((rule) => !analysisItemModule(rule)) || support.some((item) => !analysisItemModule(item))) push('通用')
      if (!keys.length) push('通用')
      return keys.map((key) => ({
        key,
        functions: functions.filter((fn) => (analysisItemModule(fn) || '通用') === key),
        rules: rules.filter((rule) => (analysisItemModule(rule) || '通用') === key),
        support: support.filter((item) => (analysisItemModule(item) || '通用') === key),
      }))
    }

    function analysisList(items, render, emptyText) {
      if (!items.length) return h('div', { style: { fontSize: 12, color: C.sub } }, emptyText)
      return h('ul', { style: { margin: 0, paddingLeft: 16, fontSize: 12, lineHeight: 1.6 } }, items.map(render))
    }

    /** Fields, states and interactions carried by one analysed function. */
    function analysisFunctionDetail(fn) {
      if (!fn || typeof fn !== 'object') return null
      const fields = Array.isArray(fn.fields) ? fn.fields : []
      const states = Array.isArray(fn.states) ? fn.states : []
      const interactions = Array.isArray(fn.interactions) ? fn.interactions : []
      if (!fields.length && !states.length && !interactions.length) return null
      const rows = []
      if (fields.length) {
        rows.push(h('div', { key: 'f' }, '字段：' + fields.map((field) =>
          (field.name || '') + (field.type ? '（' + field.type + '）' : '') + (field.required ? ' 必填' : '')).filter(Boolean).join('、')))
      }
      if (states.length) {
        rows.push(h('div', { key: 's' }, '状态：' + states.map((state) => state.name).filter(Boolean).join(' → ')))
      }
      if (interactions.length) {
        rows.push(h('div', { key: 'i' }, '交互：' + interactions
          .map((item) => (typeof item === 'string' ? item : item.name || item.text || '')).filter(Boolean).join('；')))
      }
      return h('div', { style: { fontSize: 11, color: C.sub, lineHeight: 1.6, marginTop: 2 } }, rows)
    }

    /** One app's design as 应用 → 模块 → 功能说明 / 业务规则说明 / 支撑功能说明. */
    function renderAnalysisDesign(design, keyPrefix = '', opts = {}) {
      const withRules = opts.rules !== false
      const withSupport = opts.support !== false
      return h('div', { key: keyPrefix + 'app', style: { marginBottom: 12 } }, [
        h('div', { key: 'h', style: { display: 'flex', alignItems: 'baseline', gap: 6, flexWrap: 'wrap' } }, [
          h('strong', { key: 't', style: { fontSize: 13 } }, (design && design.name) || '通用'),
          design && design.summary ? h('span', { key: 's', style: { fontSize: 11, color: C.sub } }, design.summary) : null,
        ]),
        analysisModuleGroups(design).map((group) => h('div', {
          key: keyPrefix + 'm-' + group.key,
          style: { margin: '8px 0 0 8px', paddingLeft: 8, borderLeft: '2px solid ' + C.border },
        }, [
          h('div', { key: 'n', style: { fontSize: 12, fontWeight: 600, color: C.text } }, group.key),
          h('div', { key: 'fl', style: analysisSubLabel() }, '功能说明'),
          analysisList(group.functions, (fn, index) => h('li', { key: index }, [
            h('span', { key: 'n', style: { fontWeight: 500 } }, analysisItemName(fn)),
            fn && typeof fn === 'object' && fn.description ? h('span', { key: 'd', style: { color: C.sub } }, '：' + fn.description) : null,
            fn && typeof fn === 'object' && fn.acceptance ? h('span', { key: 'a', style: { color: C.ok } }, '（验收：' + fn.acceptance + '）') : null,
            analysisFunctionDetail(fn),
          ]), '暂无功能说明'),
          withRules ? h('div', { key: 'rl', style: analysisSubLabel() }, '业务规则说明') : null,
          withRules ? analysisList(group.rules, (rule, index) => h('li', { key: index }, analysisItemName(rule)), '暂无业务规则') : null,
          withSupport ? h('div', { key: 'sl', style: analysisSubLabel() }, '支撑功能说明') : null,
          withSupport ? analysisList(group.support, (item, index) => h('li', { key: index }, analysisItemName(item)), '暂无支撑功能') : null,
        ].filter(Boolean))),
      ])
    }

    /** Integration chapter: systems first, free text as fallback. */
    function renderAnalysisIntegration(analysis) {
      const systems = Array.isArray(analysis && analysis.integrationSystems) ? analysis.integrationSystems : []
      if (!systems.length) {
        return h('div', { key: 'legacy', style: { fontSize: 12, color: C.sub, lineHeight: 1.6 } },
          (analysis && analysis.integration) || '未识别到项目范围外的集成系统')
      }
      return h('div', { key: 'systems' }, systems.map((system, index) => h('div', {
        key: index,
        style: { marginBottom: index === systems.length - 1 ? 0 : 10 },
      }, [
        h('div', { key: 'h', style: { display: 'flex', alignItems: 'baseline', gap: 6 } }, [
          h('strong', { key: 't', style: { fontSize: 13 } }, system.system || system.name || ''),
          system.direction ? h('span', { key: 'd', style: { fontSize: 11, color: C.sub } }, '方向 ' + system.direction) : null,
        ]),
        system.description ? h('div', { key: 's', style: { fontSize: 12, color: C.sub, lineHeight: 1.6 } }, system.description) : null,
        (system.items || []).length
          ? h('ul', { key: 'l', style: { margin: '4px 0 0', paddingLeft: 16, fontSize: 12, lineHeight: 1.6 } },
              system.items.map((item, i) => h('li', { key: i }, (item.name || '') + (item.detail ? '：' + item.detail : ''))))
          : h('div', { key: 'e', style: { fontSize: 12, color: C.sub } }, '暂无集成功能点'),
      ])))
    }

    /** Artifact thumbnail: absolute URL, explicit placeholder when loading fails. */
    function Thumb({ url, title }) {
      const [failed, setFailed] = useState(false)
      const box = (text) => h('div', {
        style: { display: 'flex', height: '100%', alignItems: 'center', justifyContent: 'center', color: C.sub, fontSize: 11 },
      }, text)
      if (!url) return box('生成预览图…')
      if (failed) return box('预览图不可用')
      return h('img', {
        src: absoluteHostUrl(url),
        alt: title || '',
        loading: 'lazy',
        style: { width: '100%', height: '100%', objectFit: 'cover', objectPosition: 'top center', display: 'block' },
        onError: () => setFailed(true),
      })
    }

    /** Open one artifact's unified preview page. */
    function openArtifactInBrowser(requirementId, kind, payload) {
      return openPreview(previewPathOf(kind, payload || {}))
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

    /** Tabs are a browsing/default-landing aid; they never gate generation. */
    function stageFromStatus(status) {
      if (status === '需求调研中' || status === '待需求分析') return 'clarify'
      if (status === '需求分析中') return 'analysis'
      if (status === '需求评审中') return 'review'
      if (!status) return 'clarify'
      const index = STATUS_NAMES.indexOf(status)
      return index >= 3 ? 'review' : 'analysis'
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
        error.code = body && body.code
        error.details = body && body.details
        error.detail = body && body.detail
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
            const message = error.status === 404
              ? error.message + '（接口不存在：若本机插件版本较旧，请按「设置 → 关于 → 版本与更新」的升级指引把内核、Agent、工作台三个包升级到同一版本）'
              : error.message
            if (alive) setState({ loading: false, data: null, error: message })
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

    /**
     * Surface card for the requirement's right pane: white in the light theme
     * so each block stands out from the dotted canvas, per the design spec.
     */
    function CardBlock(props) {
      return h('section', {
        style: {
          background: C.layer1,
          border: '1px solid ' + C.border,
          borderRadius: T.radius.card,
          boxShadow: C.shadow,
          padding: '14px 16px',
          marginBottom: T.space.md,
          minWidth: 0,
          overflowWrap: 'anywhere',
          wordBreak: 'break-word',
        },
      }, [
        h('header', {
          key: 'h',
          style: {
            display: 'flex',
            alignItems: 'baseline',
            gap: T.space.sm,
            rowGap: T.space.xs,
            flexWrap: 'wrap',
            marginBottom: T.space.sm,
            minWidth: 0,
          },
        }, [
          h('h3', { key: 't', style: { margin: 0, fontSize: T.font.sub, fontWeight: 600, color: C.text, minWidth: 0 } }, props.title),
          props.meta ? h('span', { key: 'm', style: { fontSize: T.font.meta, color: C.sub } }, props.meta) : null,
        ]),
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

    /** ISO 时间截到分钟：YYYY-MM-DD HH:mm。 */
    function fmtShort(value) {
      const text = String(value || '')
      return text.length >= 16 ? text.slice(0, 16).replace('T', ' ') : fmt(value)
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

      const groupHead = (key, text) => h('div', {
        key: 'g-' + key,
        style: { fontSize: T.font.meta, fontWeight: 600, color: C.sub, marginTop: T.space.xs },
      }, text)

      return h('div', { style: { display: 'grid', gap: 8, minWidth: 0 } }, [
        Object.keys(proposed).length
          ? h(Notice, {
              key: 'pending',
              tone: 'warn',
              text: pendingFields.length
                ? '会话里还有一份待确认的澄清（' + pendingFields.map((field) => fieldLabels[field] || field).join('、') + '）：在左侧会话里回复「确认」即可写入；确认前这些值只是预览。'
                : '会话里待确认的那份澄清与已写入内容一致，不会再拦截入池；如需修改，直接在左侧会话里继续说明。',
            })
          : null,
        groupHead('scope', '澄清结论'),
        ...fields.map(([key, title, hint]) =>
          h('label', { key, style: { display: 'block', minWidth: 0 } }, [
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
        groupHead('org', '提出方'),
        h('div', {
          key: 'org',
          style: {
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))',
            gap: 6,
            minWidth: 0,
          },
        }, [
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
        groupHead('apps', '涉及应用'),
        h('label', { key: 'apps', style: { display: 'block', minWidth: 0 } }, [
          h('span', { key: 'l', style: label }, '应用名称 · 逗号分隔'),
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
        h('div', { key, style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize: 12, minWidth: 0 } }, [
          h('span', { key: 'l', style: { color: C.sub, minWidth: 96 } }, labelText),
          tone ? h(Chip, { key: 'v', tone }, value) : h('span', { key: 'v', style: { minWidth: 0 } }, value),
        ])
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } }, [
        line('analysis', '分析版本', latest ? 'V' + latest.version + '（功能 ' + ((latest.analysis && latest.analysis.functions) || []).length + ' 项）' : '尚未生成', latest ? C.ok : C.idle),
        line(
          'proto',
          '原型版本',
          latestProto ? 'V' + latestProto.version + ' · ' + latestProto.status + '（' + (latestProto.pages || []).length + ' 页）' : '尚未生成',
          latestProto ? (latestProto.status === 'confirmed' ? C.ok : C.warn) : C.idle,
        ),
        line(
          'spec',
          '说明书',
          latestSpec
            ? 'V' + latestSpec.version + ' · ' + latestSpec.status + (latestSpec.quality
                ? (latestSpec.quality.conclusion === 'pass' ? ' · 质检通过' : ' · 需修改（' + (latestSpec.quality.blockers || 0) + ' 项阻断）')
                : ' · 未质检')
            : '尚未生成',
          latestSpec
            ? (latestSpec.quality && latestSpec.quality.conclusion !== 'pass' ? C.err : latestSpec.status === 'published' ? C.ok : C.warn)
            : C.idle,
        ),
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

    const EVENT_TONES = { intake: C.brand, proposal: C.warn, 'proposal-apply': C.ok, status: C.warn, 'skill-loaded': C.idle, review: C.warn }
    const eventTone = (type) => EVENT_TONES[type] || C.idle

    function OverviewPanel({ projectId, onRegister, onOpenPool }) {
      const data = useApi(projectId ? '/projects/' + projectId + '/overview' : '')
      if (data.error) return h(Notice, { text: data.error, tone: 'error' })
      if (!data.data) return h('div', { style: { color: C.sub } }, '加载中…')
      const view = data.data
      const totals = view.totals || {}
      const iteration = view.activeIteration
      const risks = view.risks || []
      const events = view.recentEvents || []
      const summary = view.summary || { lines: [] }
      const kpi = (key, title, value, tone) => h('div', {
        key,
        style: Object.assign({}, card, {
          padding: '12px 16px 14px', flex: '1 1 150px', minWidth: 150, position: 'relative',
          overflow: 'hidden', transition: 'transform .15s ease, box-shadow .15s ease',
        }),
        onMouseEnter: (event) => {
          event.currentTarget.style.transform = 'translateY(-2px)'
          event.currentTarget.style.boxShadow = '0 6px 18px rgba(15, 23, 42, 0.10)'
        },
        onMouseLeave: (event) => {
          event.currentTarget.style.transform = ''
          event.currentTarget.style.boxShadow = C.shadow
        },
      }, [
        h('span', { key: 'bar', style: { position: 'absolute', top: 0, left: 0, right: 0, height: 3, background: tone || C.brand } }),
        h('div', { key: 'l', style: { fontSize: T.font.meta, color: C.sub, marginBottom: 4 } }, title),
        h('strong', { key: 'v', style: { fontSize: 28, fontWeight: 700, color: tone || C.text, lineHeight: 1.15 } }, String(value ?? 0)),
      ])
      const percent = iteration && iteration.totalDays ? Math.min(100, Math.round((iteration.usedDays / iteration.totalDays) * 100)) : 0
      const riskTone = (level) => (level === 'high' ? C.err : C.warn)
      const boxed = (key, title, children) => h('div', { key, style: card }, [
        h('h3', { key: 't', style: { fontSize: T.font.sub, fontWeight: 600, margin: '0 0 ' + T.space.md + 'px', color: C.text } }, title),
        children,
      ])
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: T.space.md } }, [
        h('div', { key: 'head', style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } }, [
          h('span', { key: 'h', style: { fontSize: T.font.sub, fontWeight: 600 } }, 'PM 工作台'),
          h('span', { key: 'sp', style: { flex: 1 } }),
          onRegister ? h(Btn, { key: 'r', tone: 'primary', onClick: onRegister }, '登记需求') : null,
          onOpenPool ? h(Btn, { key: 'p', onClick: onOpenPool }, '进入需求池') : null,
          h(Btn, { key: 'f', small: true, onClick: () => data.reload() }, '刷新'),
        ]),
        h('div', { key: 'kpi', style: { display: 'flex', gap: 12, flexWrap: 'wrap' } }, [
          kpi('a', '需求总数', totals.total),
          kpi('b', '待澄清', totals.pendingClarify, (totals.pendingClarify || 0) > 0 ? C.warn : null),
          kpi('c', '需求池', totals.pool),
          kpi('d', '知识库产物', totals.knowledge),
          kpi('e', '未闭环建议', totals.openSuggestions, (totals.openSuggestions || 0) > 0 ? C.warn : null),
          kpi('f', '完成率', (view.completion || 0) + '%', (view.completion || 0) >= 80 ? C.ok : null),
        ]),
        h('div', { key: 'main', style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: T.space.md, alignItems: 'start' } }, [
          boxed('it', '当前迭代', iteration
            ? [
                h('div', { key: 'n', style: { display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' } }, [
                  h('strong', { key: 't', style: { fontSize: T.font.body } }, iteration.name),
                  h('span', { key: 'd', style: { fontSize: T.font.meta, color: C.sub } }, iteration.startDate + ' ~ ' + iteration.endDate),
                ]),
                h('div', { key: 'barrow', style: { display: 'flex', alignItems: 'center', gap: 10, margin: '10px 0 8px' } }, [
                  h('div', { key: 'bar', style: { flex: 1, height: 8, borderRadius: 999, background: C.layer2, overflow: 'hidden' } }, [
                    h('span', {
                      key: 'i',
                      style: {
                        display: 'block', height: '100%', width: percent + '%', borderRadius: 999,
                        background: iteration.over ? C.warn : percent >= 80 ? C.ok : C.brand,
                      },
                    }),
                  ]),
                  h('span', { key: 'p', style: { fontSize: T.font.meta, color: iteration.over ? C.warn : C.sub, whiteSpace: 'nowrap' } }, percent + '%'),
                ]),
                h('div', { key: 'meta', style: { display: 'flex', gap: 6, flexWrap: 'wrap' } }, [
                  h(Chip, { key: 'days', tone: C.idle }, '进行 ' + iteration.usedDays + '/' + iteration.totalDays + ' 天'),
                  h(Chip, { key: 'reqs', tone: C.idle }, iteration.requirementCount + ' 条需求'),
                  h(Chip, { key: 'md', tone: iteration.over ? C.warn : C.idle }, '计划 ' + iteration.plannedDays + '/' + iteration.capacityDays + ' 人天'),
                ]),
                iteration.over ? h('div', {
                  key: 'w',
                  style: {
                    fontSize: T.font.small, color: C.warn, background: C.warn + '14',
                    border: '1px solid ' + C.warn + '40', borderRadius: T.radius.control, padding: '6px 10px', marginTop: 8,
                  },
                }, '计划人天已超出容量，建议调整排期或缩减范围') : null,
              ]
            : h('div', { key: 'e', style: { fontSize: T.font.small, color: C.sub } }, '暂无进行中的迭代，可在「迭代」页创建。')),
          boxed('risk', '风险与待办（' + risks.length + '）', risks.length
            ? h('div', { key: 'list', style: { display: 'flex', flexDirection: 'column', gap: 8 } },
                risks.map((item) => h('div', {
                  key: item.type + ':' + (item.requirementId || item.title),
                  style: {
                    display: 'flex', gap: 10, alignItems: 'flex-start', padding: '8px 10px',
                    border: '1px solid ' + C.border, borderLeft: '3px solid ' + riskTone(item.level),
                    borderRadius: T.radius.control, background: C.layer2, fontSize: T.font.small,
                  },
                }, [
                  h(Chip, { key: 'l', tone: riskTone(item.level) }, item.level === 'high' ? '高风险' : '中风险'),
                  h('div', { key: 'b', style: { flex: 1, minWidth: 0 } }, [
                    h('div', { key: 't', style: { display: 'flex', gap: 6, alignItems: 'baseline', flexWrap: 'wrap' } }, [
                      item.code ? h('code', { key: 'c', style: { fontSize: T.font.meta, color: C.sub } }, item.code) : null,
                      h('span', { key: 'n', style: { fontWeight: 500 } }, item.title),
                    ]),
                    h('div', { key: 'd', style: { fontSize: T.font.meta, color: C.sub, marginTop: 2 } }, item.detail),
                  ]),
                ])))
            : h('div', { key: 'e', style: { fontSize: T.font.small, color: C.sub } }, '暂无风险提示。')),
        ]),
        h('div', { key: 'lower', style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: T.space.md, alignItems: 'start' } }, [
          boxed('ev', '近期动态', events.length
            ? events.map((item, index) => h('div', {
                key: item.id,
                style: { display: 'flex', gap: 12, position: 'relative', paddingBottom: index < events.length - 1 ? 14 : 0 },
              }, [
                h('div', { key: 'time', style: { width: 78, flexShrink: 0, textAlign: 'right', fontSize: T.font.meta, color: C.sub, paddingTop: 2 } },
                  fmtShort(item.at).slice(5, 16)),
                h('div', { key: 'rail', style: { position: 'relative', width: 10, flexShrink: 0 } }, [
                  h('span', {
                    key: 'dot',
                    style: { position: 'absolute', top: 5, left: 2, width: 8, height: 8, borderRadius: '50%', background: eventTone(item.type) },
                  }),
                  index < events.length - 1
                    ? h('span', { key: 'line', style: { position: 'absolute', top: 14, bottom: -14, left: 5, width: 2, background: C.border } })
                    : null,
                ]),
                h('div', { key: 'body', style: { flex: 1, minWidth: 0, paddingTop: 1 } }, [
                  h('div', { key: 'm', style: { fontSize: T.font.small, lineHeight: 1.5 } }, [
                    item.requirementCode ? h('code', { key: 'c', style: { fontSize: T.font.meta, color: C.brand, marginRight: 6 } }, item.requirementCode) : null,
                    item.message,
                  ]),
                  item.actorName ? h('span', { key: 'a', style: { fontSize: T.font.meta, color: C.sub } }, item.actorName) : null,
                ]),
              ]))
            : h('div', { key: 'e', style: { fontSize: T.font.small, color: C.sub } }, '暂无动态。')),
          boxed('sum', '项目摘要', [
            h('div', { key: 'lines', style: { display: 'flex', flexDirection: 'column', gap: 6 } },
              (summary.lines || []).map((line, index) => h('div', {
                key: index,
                style: { fontSize: T.font.small, lineHeight: 1.7, padding: '6px 10px', background: C.layer2, border: '1px solid ' + C.border, borderRadius: T.radius.control },
              }, line))),
            h('div', { key: 'w', style: { display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 10 } }, [
              h(Chip, { key: 'i', tone: C.brand }, '近7天登记 ' + view.weekly.intake),
              h(Chip, { key: 'a', tone: C.ok }, '提案写入 ' + view.weekly.applied),
              h(Chip, { key: 's', tone: C.warn }, '状态变更 ' + view.weekly.status),
            ]),
          ]),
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

    /* ---- knowledge base: six views -------------------------------------- */

    const KB_ORIGINS = [
      { value: 'upload', label: '上传资料' },
      { value: 'output', label: '过程产物' },
      { value: 'memory', label: '记忆文档' },
      { value: 'link', label: '登记链接' },
      { value: 'screenshot', label: '截图' },
    ]
    const KB_PAGE_TYPES = [
      { value: 'overview', label: '产品总览' },
      { value: 'module', label: '模块' },
      { value: 'feature', label: '功能' },
      { value: 'process', label: '业务流程' },
      { value: 'rule', label: '规则' },
      { value: 'integration', label: '集成' },
      { value: 'term', label: '术语' },
      { value: 'role', label: '角色权限' },
      { value: 'design-spec', label: '设计规范摘要' },
      { value: 'faq', label: 'FAQ' },
      { value: 'decision', label: '决策记录' },
      { value: 'unverified', label: '待核实清单' },
    ]
    const KB_PAGE_STATUSES = [
      { value: 'draft', label: '草稿' },
      { value: 'published', label: '已发布' },
      { value: 'stale', label: '待更新' },
      { value: 'archived', label: '已归档' },
    ]
    const KB_JOB_STATUSES = [
      { value: 'queued', label: '排队' },
      { value: 'running', label: '运行' },
      { value: 'review', label: '草稿' },
      { value: 'published', label: '已发布' },
      { value: 'failed', label: '失败' },
    ]
    const KB_JOB_TRIGGERS = { manual: '手动', 'source-change': '源变更', daily: '每日检查', gap: '缺口' }
    const KB_SOURCE_STATUSES = [
      { value: 'indexed', label: '已索引' },
      { value: 'pending', label: '待索引' },
      { value: 'failed', label: '失败' },
      { value: 'unsupported', label: '不支持' },
    ]

    function kbLabel(list, value) {
      const item = list.find((entry) => entry.value === value)
      return item ? item.label : String(value || '')
    }

    function kbStatusTone(status) {
      if (status === 'published' || status === 'indexed') return C.ok
      if (status === 'failed') return C.err
      if (status === 'running') return C.brand
      if (status === 'draft' || status === 'stale' || status === 'pending' || status === 'queued' || status === 'review') return C.warn
      return C.idle
    }

    function kbSelect(value, onChange, options, placeholder) {
      return h('select', {
        value,
        onChange: (event) => onChange(event.target.value),
        style: { fontSize: 12, padding: 4, borderRadius: 6, border: '1px solid ' + C.border2, background: C.bg, color: C.text },
      }, [h('option', { key: '', value: '' }, placeholder)].concat(options.map((item) => h('option', { key: item.value, value: item.value }, item.label))))
    }

    function openSourceFile(projectId, relPath) {
      openPreview('/previews/doc?projectId=' + encodeURIComponent(projectId) + '&path=' + encodeURIComponent(relPath || ''))
    }

    function WikiPageModal({ projectId, pageId, tick, onClose, onChanged }) {
      const data = useApi(projectId ? '/projects/' + projectId + '/wiki/pages/' + pageId + '?_=' + tick : '')
      const projects = useApi('/projects')
      const [busy, setBusy] = useState('')
      const [error, setError] = useState('')
      const [diff, setDiff] = useState(null)
      const [diffFrom, setDiffFrom] = useState('')
      const [diffTo, setDiffTo] = useState('')
      const [share, setShare] = useState(false)
      const [shareTarget, setShareTarget] = useState('')
      const [shareScope, setShareScope] = useState('')
      const [shareNote, setShareNote] = useState('')
      async function run(label, task) {
        setBusy(label)
        setError('')
        try {
          await task()
          onChanged()
        } catch (err) {
          setError(err.message)
        } finally {
          setBusy('')
        }
      }
      if (data.error) return h(Modal, { title: 'Wiki 页面', onClose }, h(Notice, { text: data.error, tone: 'error' }))
      if (!data.data) return h(Modal, { title: 'Wiki 页面', onClose }, h(Spinner))
      const page = data.data.page || {}
      const shared = Boolean(page.shared)
      const canManage = !shared && (actRole === 'pm' || actRole === 'admin')
      const canPublish = canManage && (page.status === 'draft' || page.status === 'stale')
      const canArchive = canManage && page.status !== 'archived'
      const versions = []
      const seenVersions = new Set()
      if (page.version) {
        seenVersions.add(page.version)
        versions.push({ version: page.version, status: page.status, label: 'V' + page.version + '（当前）' })
      }
      for (const entry of page.history || []) {
        if (seenVersions.has(entry.version)) continue
        seenVersions.add(entry.version)
        versions.push({ version: entry.version, status: entry.status, label: 'V' + entry.version })
      }
      const citations = Array.isArray(page.citations) ? page.citations : []
      const backlinks = Array.isArray(page.backlinks) ? page.backlinks : []
      const input = { fontSize: 12, padding: 5, borderRadius: 6, border: '1px solid ' + C.border2, background: C.bg, color: C.text }
      const citationRow = (citation, index) => {
        const ref = String((citation && (citation.source || citation.sourceRef)) || '')
        const pageRef = ref.startsWith('page:') ? ref.slice(5) : ''
        return h('div', { key: index, style: { fontSize: 12, padding: '6px 0', borderTop: '1px solid ' + C.border } }, [
          h('div', { key: 'h', style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } }, [
            h('strong', { key: 'n', style: { fontSize: 12 } }, String(index + 1) + '.'),
            pageRef
              ? h('span', { key: 'p', style: { color: C.brand } }, '引用页面 ' + pageRef)
              : h('span', { key: 's', style: { color: C.sub } }, String(ref || citation.title || '')),
            citation.type === 'chunk' && citation.heading ? h(Chip, { key: 'g', tone: C.idle }, citation.heading) : null,
            pageRef ? null : h(Btn, {
              key: 'o', small: true,
              onClick: () => openSourceFile(projectId, ref),
            }, '原文'),
          ]),
          citation.quote ? h('div', { key: 'q', style: { color: C.sub, marginTop: 2 } }, '「' + citation.quote + '」') : null,
        ])
      }
      const footer = h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } }, [
        canPublish ? h(Btn, {
          key: 'pub', tone: 'primary', busy: busy === 'publish',
          onClick: () => run('publish', () => api('/projects/' + projectId + '/wiki/pages/' + pageId + '/publish', { method: 'POST', body: {} })),
        }, '发布') : null,
        canArchive ? h(Btn, {
          key: 'arc', danger: true, busy: busy === 'archive',
          onClick: () => run('archive', () => api('/projects/' + projectId + '/wiki/pages/' + pageId + '/archive', { method: 'POST', body: {} })),
        }, '归档') : null,
        page.status === 'published' && !shared && actRole === 'admin'
          ? h(Btn, { key: 'sh', onClick: () => { setShare(true); setShareNote('') } }, '跨项目发布')
          : null,
        h(Btn, { key: 'x', onClick: onClose }, '关闭'),
      ])
      return h(Modal, { title: 'Wiki 页面', onClose, footer, wide: true }, [
        error ? h(Notice, { key: 'e', text: error, tone: 'error' }) : null,
        h('div', { key: 'head', style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 8 } }, [
          h('strong', { key: 't', style: { fontSize: 15 } }, page.title || '（无标题）'),
          h(Chip, { key: 's', tone: kbStatusTone(page.status) }, page.statusLabel || kbLabel(KB_PAGE_STATUSES, page.status)),
          h(Chip, { key: 'y', tone: C.idle }, page.pageTypeLabel || kbLabel(KB_PAGE_TYPES, page.pageType)),
          page.module ? h(Chip, { key: 'm', tone: C.violet }, page.module) : null,
          page.applicationName ? h(Chip, { key: 'a', tone: C.brand }, page.applicationName) : null,
          h(Chip, { key: 'v', tone: C.idle }, 'V' + page.version),
          shared ? h(Chip, { key: 'sh', tone: C.violet }, '跨项目') : null,
        ]),
        page.summary ? h('div', { key: 'sum', style: { fontSize: 12, color: C.sub, marginBottom: 8 } }, page.summary) : null,
        h('div', { key: 'body', style: { marginBottom: 10 } }, renderDocument(page.contentMd || '（无正文）')),
        citations.length ? h(Section, { key: 'cit', title: '引用（' + citations.length + '）' }, citations.map(citationRow)) : null,
        backlinks.length ? h(Section, { key: 'back', title: '反向链接' }, backlinks.map((entry) =>
          h('div', { key: entry.pageId, style: { fontSize: 12, padding: '3px 0' } }, [
            h('code', { key: 'c', style: { color: C.sub } }, entry.pageId),
            h('span', { key: 't', style: { marginLeft: 8 } }, entry.title),
            h(Chip, { key: 's', tone: kbStatusTone(entry.status), style: { marginLeft: 8 } }, kbLabel(KB_PAGE_STATUSES, entry.status)),
          ]),
        )) : null,
        (page.history || []).length ? h(Section, { key: 'hist', title: '版本' }, [
          h('div', { key: 'cmp', style: { display: 'flex', gap: 8, alignItems: 'center', marginBottom: 6 } }, [
            kbSelect(diffFrom, setDiffFrom, versions.map((item) => ({ value: String(item.version), label: item.label })), '起始版本'),
            kbSelect(diffTo, setDiffTo, versions.map((item) => ({ value: String(item.version), label: item.label })), '目标版本'),
            h(Btn, {
              key: 'go', small: true, busy: busy === 'diff',
              disabled: !diffFrom || !diffTo || diffFrom === diffTo,
              onClick: () => run('diff', async () => {
                const result = await api('/projects/' + projectId + '/wiki/pages/' + pageId + '/diff?from=' + encodeURIComponent(diffFrom) + '&to=' + encodeURIComponent(diffTo))
                setDiff(result)
              }),
            }, '对比'),
          ]),
          diff ? h('div', { key: 'd', style: { fontSize: 12, marginBottom: 6 } }, [
            h('div', { key: 'r', style: { color: C.err } }, (diff.removed || []).map((line) => '- ' + line).join('\n')),
            h('div', { key: 'a', style: { color: C.ok, marginTop: 4 } }, (diff.added || []).map((line) => '+ ' + line).join('\n')),
          ]) : null,
          h('div', { key: 'rows', style: { display: 'flex', flexDirection: 'column', gap: 4 } }, (page.history || []).map((entry) =>
            h('div', { key: entry.id, style: { fontSize: 12, display: 'flex', gap: 8, alignItems: 'center' } }, [
              h('code', { key: 'v', style: { color: C.sub } }, 'V' + entry.version),
              h(Chip, { key: 's', tone: kbStatusTone(entry.status) }, entry.statusLabel || kbLabel(KB_PAGE_STATUSES, entry.status)),
              h('span', { key: 't', style: { flex: 1, color: C.sub } }, fmt(entry.createdAt)),
              canManage ? h(Btn, {
                key: 'r', small: true, busy: busy === 'rollback-' + entry.version,
                onClick: () => run('rollback-' + entry.version, () => api('/projects/' + projectId + '/wiki/pages/' + pageId + '/rollback', { method: 'POST', body: { version: entry.version } })),
              }, '回滚') : null,
            ]),
          )),
        ]) : null,
        share ? h('div', { key: 'share', style: { marginTop: 10, borderTop: '1px solid ' + C.border, paddingTop: 10 } }, [
          h('div', { key: 'l', style: label }, '跨项目发布（目标项目管理员批准后可见）'),
          h('div', { key: 'f', style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } }, [
            kbSelect(shareTarget, setShareTarget, ((projects.data && projects.data.projects) || []).filter((item) => item.id !== projectId).map((item) => ({ value: item.id, label: item.name + '（' + item.id + '）' })), '选择目标项目'),
            h('input', { key: 'sc', placeholder: '发布范围说明（可选）', value: shareScope, onChange: (event) => setShareScope(event.target.value), style: Object.assign({ flex: 1, minWidth: 180 }, input) }),
            h(Btn, {
              key: 'go', tone: 'primary', small: true, busy: busy === 'share',
              disabled: !shareTarget,
              onClick: () => run('share', async () => {
                const result = await api('/projects/' + projectId + '/wiki/pages/' + pageId + '/share', { method: 'POST', body: { targetProjectId: shareTarget, scope: shareScope } })
                setShareNote(result.existing ? '该页面已向目标项目发起过发布，无需重复发起。' : '已发起，等待目标项目管理员批准。')
              }),
            }, '发起'),
          ]),
          shareNote ? h('div', { key: 'n', style: { fontSize: 12, color: C.sub, marginTop: 6 } }, shareNote) : null,
        ]) : null,
      ])
    }

    const kbTh = { textAlign: 'left', fontWeight: 500, fontSize: T.font.meta, color: C.sub, padding: '0 10px', height: 36, borderBottom: '1px solid ' + C.border, whiteSpace: 'nowrap' }
    const kbTd = { fontSize: T.font.small, padding: '10px', borderBottom: '1px solid ' + C.border, verticalAlign: 'top' }
    const kbMuted = { fontSize: T.font.meta, color: C.sub }

    function kbPageSize() {
      try {
        const saved = Number(window.localStorage.getItem('pmdesk.deliverablesPageSize'))
        if ([10, 20, 50, 100].includes(saved)) return saved
      } catch (error) { /* localStorage may be unavailable */ }
      return 20
    }

    /** 知识库源文档导入：选类型、关联产品（可选），支持一次多个文件。 */
    function ImportDocsModal({ projectId, appOptions, onClose, onUploaded }) {
      const [section, setSection] = useState('manual')
      const [applicationId, setApplicationId] = useState('')
      const [files, setFiles] = useState([])
      const [busy, setBusy] = useState('')
      const [error, setError] = useState('')
      const fileRef = React.useRef(null)
      const sectionOptions = [
        { value: 'functions', label: '功能清单' },
        { value: 'manual', label: '操作手册' },
        { value: 'spec', label: '需求规格说明书' },
        { value: 'baseline', label: '产品基线' },
        { value: 'design', label: '设计规范' },
      ]
      const control = { fontSize: 12, padding: 5, borderRadius: 6, border: '1px solid ' + C.border2, background: C.bg, color: C.text }
      function pickFiles(list) {
        const picked = Array.from(list || []).filter((file) => file && file.size <= 50 * 1024 * 1024)
        if (!picked.length) return
        setError('')
        Promise.all(picked.map((file) => new Promise((resolve, reject) => {
          const reader = new FileReader()
          reader.onload = () => resolve({ file, base64: String(reader.result || '').split(',')[1] || '' })
          reader.onerror = () => reject(new Error('读取文件失败：' + file.name))
          reader.readAsDataURL(file)
        }))).then((read) => {
          setFiles((prev) => prev.concat(read.filter((entry) => entry.base64)))
        }).catch((err) => setError(err.message))
      }
      async function upload() {
        if (!files.length) return
        setBusy('upload')
        setError('')
        try {
          for (const entry of files) {
            await api('/projects/' + projectId + '/docs/upload', {
              method: 'POST',
              body: { section, applicationId: applicationId || null, name: entry.file.name, contentBase64: entry.base64 },
            })
          }
          onUploaded()
        } catch (err) {
          setError(err.message)
        } finally {
          setBusy('')
        }
      }
      return h(Modal, {
        title: '导入文档',
        onClose,
        wide: true,
        footer: [
          h('span', { key: 'n', style: { fontSize: 11, color: C.sub, flex: 1 } }, files.length ? '已选 ' + files.length + ' 个文件' : '支持 md / txt / html / json / csv / doc / pdf / docx / xlsx / 图片，单个不超过 50 MB'),
          h(Btn, { key: 'c', onClick: onClose }, '取消'),
          h(Btn, { key: 'u', tone: 'primary', busy: busy === 'upload', disabled: !files.length, onClick: upload }, '导入'),
        ],
      }, [
        error ? h(Notice, { key: 'e', text: error, tone: 'error', onClose: () => setError('') }) : null,
        h('div', { key: 'bar', style: Object.assign({}, rowCss, { flexWrap: 'wrap', marginBottom: 10 }) }, [
          h('label', { key: 'l1', style: { fontSize: 12, color: C.sub } }, '类型'),
          h('select', { key: 's', value: section, onChange: (event) => setSection(event.target.value), style: control },
            sectionOptions.map((opt) => h('option', { key: opt.value, value: opt.value }, opt.label))),
          h('label', { key: 'l2', style: { fontSize: 12, color: C.sub } }, '关联产品'),
          h('select', { key: 'a', value: applicationId, onChange: (event) => setApplicationId(event.target.value), style: control },
            [h('option', { key: '', value: '' }, '不关联（仅项目级）')].concat(appOptions.map((opt) => h('option', { key: opt.value, value: opt.value }, opt.label)))),
          h(Btn, { key: 'p', small: true, onClick: () => fileRef.current && fileRef.current.click() }, '选择文件…'),
          h('input', {
            key: 'f', ref: fileRef, type: 'file', multiple: true, style: { display: 'none' },
            accept: '.md,.markdown,.txt,.html,.htm,.json,.csv,.doc,.pdf,.docx,.xlsx,.png,.jpg,.jpeg,.gif,.webp',
            onChange: (event) => { pickFiles(event.target.files); event.target.value = '' },
          }),
        ]),
        files.length
          ? h('div', { key: 'list', style: { display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 240, overflow: 'auto' } },
              files.map((entry, index) => h('div', {
                key: index,
                style: { display: 'flex', gap: 8, alignItems: 'center', fontSize: 12, padding: '4px 8px', border: '1px solid ' + C.border, borderRadius: 6 },
              }, [
                h('span', { key: 'n', style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, entry.file.name),
                h('span', { key: 's', style: { fontSize: 11, color: C.sub } }, Math.round(entry.file.size / 1024) + ' KB'),
                h(Btn, {
                  key: 'x', small: true, danger: true,
                  onClick: () => setFiles((prev) => prev.filter((item) => item !== entry)),
                }, '移除'),
              ])))
          : h('div', { key: 'e', style: { fontSize: 12, color: C.sub, padding: '10px 0' } }, '导入后自动登记为知识库源文档并进入索引，可在列表中勾选发起编译。'),
      ])
    }

    const ATTACH_ACCEPT = '.doc,.docx,.pdf,.ppt,.pptx,.md,.markdown,.html,.htm'
    const ATTACH_MAX_BYTES = 50 * 1024 * 1024

    /** 需求附件选择区：word / pdf / ppt / md / html，单个不超过 50MB，随需求创建一起上传。 */
    function AttachmentPicker({ files, setFiles }) {
      const [error, setError] = useState('')
      const fileRef = React.useRef(null)
      function pick(list) {
        const errors = []
        const picked = []
        Array.from(list || []).forEach((file) => {
          const ext = ('.' + String(file.name || '').split('.').pop()).toLowerCase()
          if (file.size > ATTACH_MAX_BYTES) { errors.push(file.name + ' 超过 50MB'); return }
          if (!ATTACH_ACCEPT.split(',').includes(ext)) { errors.push(file.name + ' 类型不支持'); return }
          picked.push(file)
        })
        setError(errors.join('；'))
        if (!picked.length) return
        Promise.all(picked.map((file) => new Promise((resolve, reject) => {
          const reader = new FileReader()
          reader.onload = () => resolve({ file, base64: String(reader.result || '').split(',')[1] || '' })
          reader.onerror = () => reject(new Error('读取文件失败：' + file.name))
          reader.readAsDataURL(file)
        }))).then((read) => {
          setFiles((prev) => prev.concat(read.filter((entry) => entry.base64)))
        }).catch((err) => setError(err.message))
      }
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } }, [
        h('div', { key: 'bar', style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } }, [
          h(Btn, { key: 'p', small: true, onClick: () => fileRef.current && fileRef.current.click() }, '选择附件…'),
          h('input', {
            key: 'f', ref: fileRef, type: 'file', multiple: true, style: { display: 'none' },
            accept: ATTACH_ACCEPT,
            onChange: (event) => { pick(event.target.files); event.target.value = '' },
          }),
          h('span', { key: 'h', style: { fontSize: 11, color: C.sub } }, '支持 word / pdf / ppt / md / html，单个不超过 50MB'),
        ]),
        error ? h(Notice, { key: 'e', text: error, tone: 'error', onClose: () => setError('') }) : null,
        files.length
          ? h('div', { key: 'list', style: { display: 'flex', flexDirection: 'column', gap: 4 } },
              files.map((entry, index) => h('div', {
                key: index,
                style: { display: 'flex', gap: 8, alignItems: 'center', fontSize: 12, padding: '4px 8px', border: '1px solid ' + C.border, borderRadius: 6 },
              }, [
                h('span', { key: 'n', style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, entry.file.name),
                h('span', { key: 's', style: { fontSize: 11, color: C.sub } }, Math.round(entry.file.size / 1024) + ' KB'),
                h(Btn, { key: 'x', small: true, danger: true, onClick: () => setFiles((prev) => prev.filter((item) => item !== entry)) }, '移除'),
              ])))
          : null,
      ])
    }

    function KnowledgeSourcesView({ projectId, filters, setFilters, tick, onCompiled, openPage }) {
      const [pageSize, setPageSize] = useState(kbPageSize)
      const [category, setCategory] = useState('all')
      const [draftKeyword, setDraftKeyword] = useState('')
      const [keyword, setKeyword] = useState('')
      const [iterationId, setIterationId] = useState('')
      const [pm, setPm] = useState('')
      const [from, setFrom] = useState('')
      const [to, setTo] = useState('')
      const [page, setPage] = useState(1)
      const [detail, setDetail] = useState(null)
      const [docLink, setDocLink] = useState(null)
      const [text, setText] = useState(null)
      const [picked, setPicked] = useState([])
      const [importing, setImporting] = useState(false)
      const [busy, setBusy] = useState('')
      const [error, setError] = useState('')
      // 客户端合并分页：一次性拉取全部交付物（分页循环补足）与源文档，合并后按每页条数切片。
      const LIST_PAGE = 100
      const SOURCES_LIMIT = 1000
      function listQuery(offset) {
        return '?limit=' + LIST_PAGE + '&offset=' + offset +
          '&category=' + encodeURIComponent(category) +
          (keyword ? '&keyword=' + encodeURIComponent(keyword) : '') +
          (iterationId ? '&iterationId=' + encodeURIComponent(iterationId) : '') +
          (pm ? '&pm=' + encodeURIComponent(pm) : '') +
          (from ? '&from=' + encodeURIComponent(from) : '') +
          (to ? '&to=' + encodeURIComponent(to) : '')
      }
      const query = listQuery(0)
      const list = useApi(projectId ? '/projects/' + projectId + '/deliverables' + query : '')
      const [listExtra, setListExtra] = useState([])
      useEffect(() => {
        let cancelled = false
        async function gather() {
          const first = list.data
          if (!first || first.total <= first.items.length) {
            if (!cancelled) setListExtra([])
            return
          }
          const rest = []
          let offset = first.items.length
          while (offset < first.total && rest.length + first.items.length < 1000) {
            try {
              const next = await api('/projects/' + projectId + '/deliverables' + listQuery(offset))
              const pageItems = (next && next.items) || []
              if (!pageItems.length) break
              rest.push(...pageItems)
              offset += pageItems.length
            } catch (err) {
              break
            }
          }
          if (!cancelled) setListExtra(rest)
        }
        gather()
        return () => { cancelled = true }
      }, [list.data])
      const sourceQs = ['limit=' + SOURCES_LIMIT]
      if (filters.origin) sourceQs.push('origin=' + encodeURIComponent(filters.origin))
      if (filters.applicationId) sourceQs.push('applicationId=' + encodeURIComponent(filters.applicationId))
      if (filters.status) sourceQs.push('status=' + encodeURIComponent(filters.status))
      sourceQs.push('_=' + tick)
      const sourcesApi = useApi(projectId ? '/projects/' + projectId + '/knowledge/sources?' + sourceQs.join('&') : '')
      const allSourcesApi = useApi(projectId ? '/projects/' + projectId + '/knowledge/sources?limit=' + SOURCES_LIMIT + '&_=' + tick : '')
      const coverage = useApi(projectId ? '/projects/' + projectId + '/knowledge/coverage?_=' + tick : '')
      const apps = useApi(projectId ? '/projects/' + projectId + '/applications' : '')
      useEffect(() => { setPage(1) }, [category, keyword, iterationId, pm, from, to, pageSize])
      function changePageSize(size) {
        setPageSize(size)
        try { window.localStorage.setItem('pmdesk.deliverablesPageSize', String(size)) } catch (err) { /* ignore */ }
      }
      const data = list.data || {}
      const items = ((data.items || []).concat(listExtra))
      const counts = data.counts || {}
      const tabs = data.categories || [
        { key: 'all', label: '全部' }, { key: 'flowchart', label: '流程图' }, { key: 'prototype', label: '原型' },
        { key: 'spec', label: '需求规格说明书' }, { key: 'feature-list', label: '功能清单' },
        { key: 'manual', label: '操作手册' }, { key: 'other', label: '其它' },
      ]
      const options = data.options || {}
      const hasFilters = Boolean(keyword || iterationId || pm || from || to)
      const appOptions = ((apps.data && apps.data.applications) || []).map((item) => ({ value: item.id, label: item.name }))
      const sources = (sourcesApi.data && sourcesApi.data.sources) || []
      const allSources = (allSourcesApi.data && allSourcesApi.data.sources) || []
      const sourceByRel = new Map()
      for (const source of allSources) sourceByRel.set(source.relPath, source)
      const coverageStats = coverage.data && coverage.data.sources
      const indexedCount = coverageStats ? (coverageStats.byOrigin || []).reduce((sum, item) => sum + (item.indexed || 0), 0) : null
      const shownDeliverableRel = new Set(items.map((item) => (item.doc && item.doc.relPath) || '').filter(Boolean))
      const sourceOnly = sources.filter((source) => !shownDeliverableRel.has(source.relPath))
      const merged = items.concat(sourceOnly)
      const mergedTotal = merged.length
      const safePage = Math.min(page, Math.max(1, Math.ceil(mergedTotal / pageSize)))
      const paged = merged.slice((safePage - 1) * pageSize, safePage * pageSize)

      async function run(label, task) {
        setBusy(label)
        setError('')
        try {
          await task()
          list.reload()
          coverage.reload()
          sourcesApi.reload()
          allSourcesApi.reload()
        } catch (err) {
          setError(err.message)
        } finally {
          setBusy('')
        }
      }
      function toggle(id) {
        setPicked((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : prev.concat(id)))
      }
      function clearFilters() {
        setDraftKeyword(''); setKeyword(''); setIterationId(''); setPm(''); setFrom(''); setTo('')
      }
      async function open(item) {
        setError('')
        try {
          setDetail(await api('/projects/' + projectId + '/deliverables/' + item.kind + '/' + item.id))
        } catch (err) {
          setError(err.message)
        }
      }
      function docFilePath(item) {
        const app = item.doc.applicationId ? '&applicationId=' + encodeURIComponent(item.doc.applicationId) : ''
        return '/previews/doc?projectId=' + encodeURIComponent(projectId) + '&path=' + encodeURIComponent(item.doc.relPath) + app
      }
      const HTML_KINDS = { spec: 1, 'iteration-spec': 1, flowchart: 1, prototype: 1, analysis: 1 }
      function preview(item) {
        if (item.doc) {
          if (!item.doc.previewable) return word(item)
          return openPreview(docFilePath(item))
        }
        if (HTML_KINDS[item.kind]) return openPreview(previewPathOf(item.kind, { id: item.id, annotated: true }))
        return open(item)
      }
      async function word(item) {
        setError('')
        try {
          if (item.doc) return await downloadFile('/projects/' + projectId + '/docs/file?path=' + encodeURIComponent(item.doc.relPath) + (item.doc.applicationId ? '&applicationId=' + encodeURIComponent(item.doc.applicationId) : ''), item.title + '.' + item.format)
          if (item.kind === 'spec' || item.kind === 'iteration-spec') {
            return await downloadFile('/projects/' + projectId + '/deliverables/' + item.kind + '/' + item.id + '/word', item.title + '.docx')
          }
          return setError('该产物没有 Word 版本，可在详情中导出 HTML / Markdown / JSON。')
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

      const head = ['选择', '类型', '产物', '所属需求', '迭代', '产品经理', '版本/状态', '创建时间', '更新时间', '操作']
      const compileCheck = (relPath) => {
        const source = sourceByRel.get(relPath)
        if (!source) return null
        const indexable = source.extractStatus === 'indexed'
        return h('input', {
          key: 'c', type: 'checkbox', checked: picked.includes(source.id), disabled: !indexable,
          onChange: () => toggle(source.id),
          title: indexable ? '勾选后发起编译' : '未索引的源不能编译',
        })
      }
      const sourceIdOf = (relPath) => {
        const source = sourceByRel.get(relPath)
        return source && source.extractStatus === 'indexed' ? source.id : null
      }
      const visibleIds = []
      for (const row of paged) {
        if (row.kind) {
          if (!row.doc) continue
          const id = sourceIdOf(row.doc.relPath)
          if (id) visibleIds.push(id)
        } else if (row.extractStatus === 'indexed') {
          visibleIds.push(row.id)
        }
      }
      const uniqueVisible = Array.from(new Set(visibleIds))
      const allVisibleSelected = uniqueVisible.length > 0 && uniqueVisible.every((id) => picked.includes(id))
      const filteredIds = (() => {
        const ids = new Set()
        for (const source of sources) if (source.extractStatus === 'indexed') ids.add(source.id)
        for (const item of items) {
          if (!item.doc) continue
          const id = sourceIdOf(item.doc.relPath)
          if (id) ids.add(id)
        }
        return Array.from(ids)
      })()
      const allFilteredSelected = filteredIds.length > 0 && filteredIds.every((id) => picked.includes(id))
      function toggleVisible() {
        setPicked((prev) => (allVisibleSelected
          ? prev.filter((id) => !uniqueVisible.includes(id))
          : Array.from(new Set(prev.concat(uniqueVisible)))))
      }
      function toggleFiltered() {
        setPicked((prev) => (allFilteredSelected
          ? prev.filter((id) => !filteredIds.includes(id))
          : Array.from(new Set(prev.concat(filteredIds)))))
      }
      function deliverableRow(item) {
        const stamp = item.stale ? ' · 待更新' : ''
        const docSource = item.doc ? sourceByRel.get(item.doc.relPath) : null
        return h('tr', { key: item.kind + ':' + item.id }, [
          h('td', { key: 'c', style: kbTd }, item.doc ? compileCheck(item.doc.relPath) : h('span', { style: kbMuted }, '—')),
          h('td', { key: 'k', style: kbTd }, h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } }, [
            h(Chip, { key: 'c', tone: C.idle }, item.kindLabel || item.kind),
            item.doc ? h(Chip, { key: 'd', tone: C.brand }, '上传') : null,
          ])),
          h('td', { key: 't', style: Object.assign({}, kbTd, { minWidth: 220 }) }, [
            h('div', { key: 'n', style: { fontWeight: 500 } }, item.title || '未命名产物'),
            item.doc ? h('div', { key: 's', style: kbMuted }, (item.doc.applicationName || '全局') + ' · ' + item.doc.sectionLabel
              + (item.doc.productNames && item.doc.productNames.length ? ' · 关联产品：' + item.doc.productNames.join('、') : '')
              + (item.doc.previewable ? '' : ' · 不可预览')) : null,
          ]),
          h('td', { key: 'r', style: kbTd }, item.requirementCode
            ? h('div', null, [
                h('code', { key: 'c', style: { fontSize: T.font.meta, color: C.brand } }, item.requirementCode),
                h('div', { key: 't', style: kbMuted }, item.requirementTitle || ''),
              ])
            : h('span', { style: kbMuted }, '—')),
          h('td', { key: 'i', style: kbTd }, item.iterationName || h('span', { style: kbMuted }, '—')),
          h('td', { key: 'p', style: kbTd }, item.productManager || h('span', { style: kbMuted }, '—')),
          h('td', { key: 'v', style: kbTd }, h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' } }, [
            item.version ? h('span', { key: 't' }, 'V' + item.version + ' · ' + (item.status || '') + stamp) : h('span', { key: 't' }, item.status || '—'),
            docSource ? h(Chip, { key: 's', tone: kbStatusTone(docSource.extractStatus) }, kbLabel(KB_SOURCE_STATUSES, docSource.extractStatus)) : null,
          ])),
          h('td', { key: 'ca', style: Object.assign({}, kbTd, kbMuted) }, item.createdAt ? fmt(item.createdAt) : '—'),
          h('td', { key: 'ua', style: Object.assign({}, kbTd, kbMuted) }, item.updatedAt ? fmt(item.updatedAt) : '—'),
          h('td', { key: 'x', style: kbTd }, h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } }, [
            h(Btn, { key: 'p', small: true, onClick: () => preview(item) }, item.doc && !item.doc.previewable ? '下载' : '预览'),
            item.kind && HTML_KINDS[item.kind]
              ? h(Btn, { key: 'po', small: true, onClick: () => openPreview(previewPathOf(item.kind, { id: item.id })), title: '打开原始页面（不带标注）' }, '原版')
              : null,
            h(Btn, { key: 'w', small: true, onClick: () => word(item) }, 'Word'),
            item.doc ? h(Btn, { key: 'l', small: true, onClick: () => setDocLink(item.doc) }, '关联产品') : null,
          ])),
        ])
      }
      function sourceRow(source) {
        return h('tr', { key: source.id }, [
          h('td', { key: 'c', style: kbTd }, compileCheck(source.relPath)),
          h('td', { key: 'k', style: kbTd }, h(Chip, { tone: C.idle }, source.originLabel || kbLabel(KB_ORIGINS, source.origin))),
          h('td', { key: 't', style: Object.assign({}, kbTd, { minWidth: 220 }) }, [
            h('div', { key: 'n', style: { fontWeight: 500 } }, source.title || source.relPath),
            h('div', { key: 's', style: kbMuted }, [
              h('code', { key: 'c', style: { fontSize: T.font.meta, color: C.sub } }, source.relPath),
              source.applicationName ? h('span', { key: 'a' }, ' · ' + source.applicationName) : null,
            ]),
          ]),
          h('td', { key: 'r', style: kbTd }, h('span', { style: kbMuted }, '—')),
          h('td', { key: 'i', style: kbTd }, h('span', { style: kbMuted }, '—')),
          h('td', { key: 'p', style: kbTd }, h('span', { style: kbMuted }, '—')),
          h('td', { key: 'v', style: kbTd }, h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' } }, [
            h(Chip, { key: 's', tone: kbStatusTone(source.extractStatus) }, kbLabel(KB_SOURCE_STATUSES, source.extractStatus)),
            source.extractError ? h('span', { key: 'er', style: { color: C.err } }, source.extractError) : null,
          ])),
          h('td', { key: 'ca', style: Object.assign({}, kbTd, kbMuted) }, source.createdAt ? fmt(source.createdAt) : '—'),
          h('td', { key: 'ua', style: Object.assign({}, kbTd, kbMuted) }, source.updatedAt ? fmt(source.updatedAt) : '—'),
          h('td', { key: 'x', style: kbTd }, h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } }, [
            h(Btn, { key: 'f', small: true, onClick: () => openSourceFile(projectId, source.relPath) }, '原文'),
            source.extractStatus === 'indexed'
              ? h(Btn, {
                  key: 'txt', small: true, busy: busy === 'extract',
                  onClick: () => run('extract', async () => {
                    setText(await api('/projects/' + projectId + '/docs/extract?path=' + encodeURIComponent(source.relPath)))
                  }),
                }, '正文')
              : null,
          ])),
        ])
      }

      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12 } }, [
        h('div', { key: 'tabs', style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' } },
          tabs.map((tab) => h('button', {
            key: tab.key,
            type: 'button',
            onClick: () => setCategory(tab.key),
            style: {
              fontSize: T.font.body,
              height: 30,
              padding: '0 12px',
              borderRadius: T.radius.pill,
              border: '1px solid ' + (category === tab.key ? 'transparent' : C.border2),
              background: category === tab.key ? C.text : C.layer1,
              color: category === tab.key ? C.onPrimary : C.text,
              cursor: 'pointer',
            },
          }, tab.label + ' ' + (counts[tab.key] ?? 0)))
            .concat([h('span', { key: 'sp', style: { flex: 1 } }),
              h(Btn, { key: 'r', small: true, onClick: () => { list.reload(); sourcesApi.reload(); allSourcesApi.reload(); coverage.reload() } }, '刷新')])),
        h('div', { key: 'bar', style: Object.assign({}, rowCss, { flexWrap: 'wrap' }) }, [
          h('input', {
            key: 'k',
            placeholder: '搜索需求编号/标题/产物，回车查询',
            value: draftKeyword,
            onChange: (e) => setDraftKeyword(e.target.value),
            onKeyDown: (e) => { if (e.key === 'Enter') setKeyword(draftKeyword.trim()) },
            style: Object.assign({ width: 240 }, inputCss),
          }),
          h(Btn, { key: 'q', small: true, onClick: () => setKeyword(draftKeyword.trim()) }, '搜索'),
          h('select', { key: 'i', value: iterationId, onChange: (e) => setIterationId(e.target.value), style: inputCss },
            [h('option', { key: 'all', value: '' }, '全部迭代')].concat((options.iterations || []).map((it) =>
              h('option', { key: it.id, value: it.id }, it.name)))),
          h('select', { key: 'p', value: pm, onChange: (e) => setPm(e.target.value), style: inputCss },
            [h('option', { key: 'all', value: '' }, '全部产品经理')].concat((options.productManagers || []).map((name) =>
              h('option', { key: name, value: name }, name)))),
          h('input', { key: 'f', type: 'date', value: from, onChange: (e) => setFrom(e.target.value), style: inputCss }),
          h('span', { key: 'dash', style: kbMuted }, '至'),
          h('input', { key: 't', type: 'date', value: to, onChange: (e) => setTo(e.target.value), style: inputCss }),
          hasFilters ? h(Btn, { key: 'c', small: true, onClick: clearFilters }, '清空筛选') : null,
        ]),
        h('div', { key: 'kb-bar', style: Object.assign({}, rowCss, { flexWrap: 'wrap' }) }, [
          h(Btn, {
            key: 'imp', small: true, tone: 'primary', onClick: () => setImporting(true),
          }, '导入文档'),
          h('span', { key: 'l1', style: kbMuted }, '来源类型'),
          kbSelect(filters.origin, setFilters('origin'), KB_ORIGINS, '全部来源'),
          h('span', { key: 'l2', style: kbMuted }, '产品'),
          kbSelect(filters.applicationId, setFilters('applicationId'), appOptions, '全部产品'),
          h('span', { key: 'l3', style: kbMuted }, '索引状态'),
          kbSelect(filters.status, setFilters('status'), KB_SOURCE_STATUSES, '全部状态'),
          h(Btn, {
            key: 'scan', small: true, busy: busy === 'rescan',
            onClick: () => run('rescan', () => api('/projects/' + projectId + '/knowledge/sources/rescan', { method: 'POST', body: {} })),
          }, '重新扫描'),
          h(Btn, {
            key: 'all', small: true, disabled: !filteredIds.length,
            onClick: toggleFiltered, title: '选中当前筛选条件下的全部可编译源文档',
          }, allFilteredSelected ? '取消全选' : '全选筛选结果（' + filteredIds.length + '）'),
          h(Btn, {
            key: 'job', small: true, tone: 'primary', busy: busy === 'compile', disabled: !picked.length,
            onClick: () => run('compile', async () => {
              await api('/projects/' + projectId + '/wiki/jobs', { method: 'POST', body: { trigger: 'manual', sourceIds: picked } })
              setPicked([])
              onCompiled()
            }),
          }, '发起编译' + (picked.length ? '（' + picked.length + '）' : '')),
          h('span', { key: 'n', style: kbMuted }, '共 ' + mergedTotal + ' 项'),
          coverageStats ? h('span', { key: 'c', style: kbMuted },
            '源文档 ' + coverageStats.total + ' · 已索引 ' + (indexedCount == null ? '—' : indexedCount)) : null,
        ]),
        error ? h(Notice, { key: 'e', text: error, tone: 'error', onClose: () => setError('') }) : null,
        !list.data ? h(Spinner, { key: 'l' }) : mergedTotal === 0
          ? h(Empty, { key: 'empty', text: hasFilters ? '没有匹配的产物，可清空筛选后重试。' : '暂无源文档：上传资料、生成产物或登记链接后会自动登记并索引。' })
          : h('div', { key: 'table' }, [
              h('div', { key: 'wrap', style: Object.assign({}, card, { padding: 0, overflowX: 'auto' }) },
                h('table', { style: { width: '100%', borderCollapse: 'collapse' } }, [
                  h('thead', { key: 'h' }, h('tr', null, head.map((text) => text === '选择'
                    ? h('th', {
                        key: text, style: Object.assign({ width: 36 }, kbTh),
                      }, h('input', { type: 'checkbox', checked: allVisibleSelected, onChange: toggleVisible, title: '全选本页可编译源' }))
                    : h('th', { key: text, style: kbTh }, text)))),
                  h('tbody', { key: 'b' }, paged.map((row) => (row.kind ? deliverableRow(row) : sourceRow(row)))),
                ])),
              h(Pager, {
                key: 'pg', page: safePage, total: mergedTotal, size: pageSize,
                onChange: setPage, alwaysShow: true,
                sizeOptions: [10, 20, 50, 100], onSizeChange: changePageSize,
              }),
            ]),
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
        }, h(DeliverablePreview, { detail, projectId })) : null,
        docLink ? h(DocProductsModal, {
          key: 'doclink', projectId, doc: docLink,
          onClose: () => setDocLink(null),
          onSaved: () => { setDocLink(null); if (list.reload) list.reload() },
        }) : null,
        text ? h(Modal, {
          key: 'text', title: text.name || '正文预览', onClose: () => setText(null), wide: true,
        }, [
          text.error ? h(Notice, { key: 'er', text: text.error, tone: 'error' }) : null,
          h('div', { key: 'b', style: { fontSize: 12, whiteSpace: 'pre-wrap', maxHeight: '60vh', overflow: 'auto' } },
            (text.text || '') + (text.truncated ? '\n…（正文过长，已截断）' : '')),
        ]) : null,
        importing ? h(ImportDocsModal, {
          key: 'imp', projectId, appOptions,
          onClose: () => setImporting(false),
          onUploaded: () => { setImporting(false); list.reload(); coverage.reload(); sourcesApi.reload(); allSourcesApi.reload() },
        }) : null,
      ])
    }

    function KnowledgePagesView({ projectId, filters, setFilters, tick, onCompiled, openPage }) {
      const qs = []
      if (filters.status) qs.push('status=' + encodeURIComponent(filters.status))
      if (filters.pageType) qs.push('pageType=' + encodeURIComponent(filters.pageType))
      if (filters.applicationId) qs.push('applicationId=' + encodeURIComponent(filters.applicationId))
      if (filters.q) qs.push('q=' + encodeURIComponent(filters.q))
      qs.push('_=' + tick)
      const list = useApi(projectId ? '/projects/' + projectId + '/wiki/pages?' + qs.join('&') : '')
      const shares = useApi(projectId ? '/projects/' + projectId + '/wiki/shares?_=' + tick : '')
      const apps = useApi(projectId ? '/projects/' + projectId + '/applications' : '')
      const [picked, setPicked] = useState([])
      const [busy, setBusy] = useState('')
      const [error, setError] = useState('')
      async function run(label, task) {
        setBusy(label)
        setError('')
        try {
          await task()
          list.reload()
          shares.reload()
        } catch (err) {
          setError(err.message)
        } finally {
          setBusy('')
        }
      }
      function toggle(id) {
        setPicked((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : prev.concat(id)))
      }
      const appOptions = ((apps.data && apps.data.applications) || []).map((item) => ({ value: item.id, label: item.name }))
      const pages = (list.data && list.data.pages) || []
      const incoming = (shares.data && shares.data.incoming) || []
      const outgoing = (shares.data && shares.data.outgoing) || []
      const isAdmin = actRole === 'admin'
      const [page, setPage] = useState(1)
      const pageSize = 20
      useEffect(() => { setPage(1) }, [filters.status, filters.pageType, filters.applicationId, filters.q])
      const paged = pages.slice((page - 1) * pageSize, page * pageSize)
      const input = { fontSize: 12, padding: 5, borderRadius: 6, border: '1px solid ' + C.border2, background: C.bg, color: C.text }
      const shareStatus = { proposed: '待批准', approved: '已批准', rejected: '已拒绝', withdrawn: '已撤回' }
      const head = ['选择', '页面', '类型', '状态', '版本', '更新时间', '操作']
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } }, [
        h('div', { key: 'bar', style: Object.assign({}, rowCss, { flexWrap: 'wrap' }) }, [
          kbSelect(filters.status, setFilters('status'), KB_PAGE_STATUSES, '全部状态'),
          kbSelect(filters.pageType, setFilters('pageType'), KB_PAGE_TYPES, '全部类型'),
          kbSelect(filters.applicationId, setFilters('applicationId'), appOptions, '全部产品'),
          h('input', { key: 'q', placeholder: '标题关键词', value: filters.q, onChange: (event) => setFilters('q')(event.target.value), style: Object.assign({ width: 140 }, input) }),
          h(Btn, {
            key: 'job', small: true, tone: 'primary', busy: busy === 'compile', disabled: !picked.length,
            onClick: () => run('compile', async () => {
              await api('/projects/' + projectId + '/wiki/jobs', { method: 'POST', body: { trigger: 'manual', pageIds: picked } })
              setPicked([])
              onCompiled()
            }),
          }, '增量编译' + (picked.length ? '（' + picked.length + '）' : '')),
          h('span', { key: 'n', style: kbMuted }, '共 ' + pages.length + ' 页'),
        ]),
        error ? h(Notice, { key: 'e', text: error, tone: 'error' }) : null,
        !list.data ? h(Spinner, { key: 'l' }) : !pages.length
          ? h(Empty, { key: 'empty' }, '还没有 Wiki 页面。先在源文档视图发起编译，或等待 Agent 生成页面草稿。')
          : h('div', { key: 'table' }, [
              h('div', { key: 'wrap', style: Object.assign({}, card, { padding: 0, overflowX: 'auto' }) },
                h('table', { style: { width: '100%', borderCollapse: 'collapse' } }, [
                  h('thead', { key: 'h' }, h('tr', null, head.map((text) => h('th', { key: text, style: kbTh }, text)))),
                  h('tbody', { key: 'b' }, paged.map((page) =>
                    h('tr', { key: page.id }, [
                      h('td', { key: 'c', style: kbTd }, h('input', {
                        type: 'checkbox', checked: picked.includes(page.id),
                        disabled: page.status !== 'stale' || Boolean(page.shared),
                        onChange: () => toggle(page.id),
                        title: page.status === 'stale' && !page.shared ? '勾选待更新页面发起增量编译' : '只有本项目的待更新页面可增量编译',
                      })),
                      h('td', { key: 't', style: Object.assign({}, kbTd, { minWidth: 200 }) }, [
                        h('span', {
                          key: 'n', style: { fontWeight: 500, cursor: 'pointer', color: C.brand },
                          onClick: () => openPage(page.id),
                        }, page.title),
                        page.module ? h('div', { key: 'm', style: kbMuted }, page.module + (page.applicationName ? ' · ' + page.applicationName : '')) : null,
                      ]),
                      h('td', { key: 'y', style: kbTd }, h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } }, [
                        h(Chip, { key: 't', tone: C.idle }, page.pageTypeLabel || kbLabel(KB_PAGE_TYPES, page.pageType)),
                        page.shared ? h(Chip, { key: 'sh', tone: C.violet }, '跨项目') : null,
                      ])),
                      h('td', { key: 's', style: kbTd }, h(Chip, { tone: kbStatusTone(page.status) }, page.statusLabel || kbLabel(KB_PAGE_STATUSES, page.status))),
                      h('td', { key: 'v', style: kbTd }, 'V' + page.version),
                      h('td', { key: 'd', style: Object.assign({}, kbTd, kbMuted) }, fmt(page.updatedAt)),
                      h('td', { key: 'x', style: kbTd }, h('div', { style: { display: 'flex', gap: 6 } }, [
                        h(Btn, { key: 'view', small: true, onClick: () => openPage(page.id) }, '查看'),
                        !page.shared && (page.status === 'draft' || page.status === 'stale')
                          ? h(Btn, {
                              key: 'p', small: true, tone: 'primary', busy: busy === 'pub-' + page.id,
                              onClick: () => run('pub-' + page.id, () => api('/projects/' + projectId + '/wiki/pages/' + page.id + '/publish', { method: 'POST', body: {} })),
                            }, '发布')
                          : null,
                        !page.shared && page.status !== 'archived'
                          ? h(Btn, {
                              key: 'a', small: true, danger: true, busy: busy === 'arc-' + page.id,
                              onClick: () => run('arc-' + page.id, () => api('/projects/' + projectId + '/wiki/pages/' + page.id + '/archive', { method: 'POST', body: {} })),
                            }, '归档')
                          : null,
                      ])),
                    ]))),
                ])),
              h(Pager, { key: 'pg', page, total: pages.length, size: pageSize, onChange: setPage, alwaysShow: true }),
            ]),
        (incoming.length || outgoing.length) ? h(Section, { key: 'shares', title: '跨项目发布' }, [
          incoming.length ? h('div', { key: 'in', style: { marginBottom: 6 } }, [
            h('div', { key: 't', style: { fontSize: 11, color: C.sub, marginBottom: 4 } }, '待本项目管理员的授权'), 
            ...incoming.map((share) => h('div', { key: share.id, style: { fontSize: 12, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', padding: '4px 0' } }, [
              h('code', { key: 'p', style: { color: C.sub } }, share.sourceProjectId),
              h('span', { key: 'n' }, share.pageTitle + ' · V' + share.version),
              h(Chip, { key: 's', tone: share.status === 'approved' ? C.ok : share.status === 'proposed' ? C.warn : C.idle }, shareStatus[share.status] || share.status),
              share.scope ? h('span', { key: 'sc', style: { color: C.sub, flex: 1 } }, share.scope) : null,
              isAdmin && share.status === 'proposed'
                ? h(Btn, {
                    key: 'ok', small: true, tone: 'primary', busy: busy === 'app-' + share.id,
                    onClick: () => run('app-' + share.id, () => api('/projects/' + projectId + '/wiki/shares/' + share.id + '/decide', { method: 'POST', body: { approve: true } })),
                  }, '批准')
                : null,
              isAdmin && share.status === 'proposed'
                ? h(Btn, {
                    key: 'no', small: true, danger: true, busy: busy === 'rej-' + share.id,
                    onClick: () => run('rej-' + share.id, () => api('/projects/' + projectId + '/wiki/shares/' + share.id + '/decide', { method: 'POST', body: { approve: false } })),
                  }, '拒绝')
                : null,
            ])),
          ]) : null,
          outgoing.length ? h('div', { key: 'out' }, [
            h('div', { key: 't', style: { fontSize: 11, color: C.sub, marginBottom: 4 } }, '本页面向其它项目发起的发布'),
            ...outgoing.map((share) => h('div', { key: share.id, style: { fontSize: 12, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', padding: '4px 0' } }, [
              h('code', { key: 'p', style: { color: C.sub } }, share.targetProjectId),
              h('span', { key: 'n' }, share.pageTitle + ' · V' + share.version),
              h(Chip, { key: 's', tone: share.status === 'approved' ? C.ok : share.status === 'proposed' ? C.warn : C.idle }, shareStatus[share.status] || share.status),
              isAdmin && (share.status === 'proposed' || share.status === 'approved')
                ? h(Btn, {
                    key: 'w', small: true, danger: true, busy: busy === 'wd-' + share.id,
                    onClick: () => run('wd-' + share.id, () => api('/projects/' + projectId + '/wiki/shares/' + share.id + '/decide', { method: 'POST', body: { approve: false } })),
                  }, '撤回')
                : null,
            ])),
          ]) : null,
        ]) : null,
      ])
    }

    function KnowledgeTreeView({ projectId, tick, openPage }) {
      const tree = useApi(projectId ? '/projects/' + projectId + '/wiki/pages?tree=1&_=' + tick : '')
      if (tree.error) return h(Notice, { text: tree.error, tone: 'error' })
      if (!tree.data) return h(Spinner)
      const products = tree.data.tree || []
      if (!products.length) return h(Empty, { text: '还没有主题树。发布 Wiki 页面后按产品、模块与页面类型自动组织。' })
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } }, products.map((product) =>
        h('div', {
          key: product.applicationId || 'root',
          style: { padding: '10px 12px', background: C.layer1, border: '1px solid ' + C.border, borderRadius: T.radius.card, boxShadow: C.shadow },
        }, [
          h('div', { key: 'a', style: { fontSize: 13, fontWeight: 600, marginBottom: 6 } }, [
            product.applicationName || '未关联产品',
            product.applicationId ? h('code', { key: 'c', style: { color: C.sub, fontSize: 11, marginLeft: 8 } }, product.applicationId) : null,
          ]),
          ...product.modules.map((mod) => h('div', { key: mod.module || 'root', style: { marginBottom: 4, paddingLeft: 10 } }, [
            h('div', { key: 'm', style: { fontSize: 12, color: C.sub, fontWeight: 600 } }, mod.module || '未分模块'),
            ...mod.types.map((type) => h('div', { key: type.pageType, style: { paddingLeft: 14 } }, [
              h('div', { key: 't', style: { fontSize: 11, color: C.sub, margin: '4px 0 2px' } }, type.pageTypeLabel || kbLabel(KB_PAGE_TYPES, type.pageType)),
              ...type.pages.map((page) => h('div', { key: page.id, style: { fontSize: 12, display: 'flex', gap: 8, alignItems: 'center', padding: '2px 0' } }, [
                h('span', {
                  key: 'n', style: { cursor: 'pointer', color: C.brand, flex: 1 },
                  onClick: () => openPage(page.id),
                }, page.title),
                h(Chip, { key: 's', tone: kbStatusTone(page.status) }, page.statusLabel || kbLabel(KB_PAGE_STATUSES, page.status)),
                h('span', { key: 'v', style: { color: C.sub } }, 'V' + page.version),
              ])),
            ])),
          ])),
        ]),
      ))
    }

    function KnowledgeGraphView({ projectId, tick, openPage }) {
      const [seed, setSeed] = useState('')
      const [relationFilter, setRelationFilter] = useState('')
      const [nodeTypeFilter, setNodeTypeFilter] = useState('')
      const path = projectId
        ? '/projects/' + projectId + '/knowledge/graph' + (seed ? '?seed=' + encodeURIComponent(seed) + '&depth=1' : '?depth=1') + '&_=' + tick
        : ''
      const graph = useApi(path)
      const ontology = useApi(projectId ? '/projects/' + projectId + '/knowledge/ontology?_=' + tick : '')
      if (graph.error) return h(Notice, { text: graph.error, tone: 'error' })
      if (!graph.data) return h(Spinner)
      const nodes = graph.data.nodes || []
      const edges = graph.data.edges || []
      const relations = (ontology.data && ontology.data.relations) || []
      const cqs = (ontology.data && ontology.data.cqs) || []
      const relationOptions = [{ value: '', label: '全部关系' }].concat(relations.map((rel) => ({ value: rel.type, label: rel.label + '（' + rel.type + '）' })))
      const nodeTypeOptions = [{ value: '', label: '全部节点类型' }].concat(Array.from(new Set(nodes.map((node) => node.type))).map((type) => ({ value: type, label: type })))
      const cqSourceLabel = (kind) => ({ qa: '问答', gap: '缺口', page: '页面', manual: '手动' })[kind] || kind
      const byId = new Map(nodes.map((node) => [node.id, node]))
      if (!nodes.length) return h(Empty, { text: seed ? '该节点附近还没有图谱数据。' : '还没有图谱数据。发布 Wiki 页面或登记源文档后会自动建立节点与关系。' })
      const shownNodes = nodeTypeFilter ? nodes.filter((node) => node.type === nodeTypeFilter) : nodes
      const shownIds = new Set(shownNodes.map((node) => node.id))
      const shownEdges = edges.filter((edge) =>
        (!relationFilter || edge.relation === relationFilter) && shownIds.has(edge.from) && shownIds.has(edge.to))
      const typeTone = (type) => (type === 'page' ? C.brand : type === 'document' ? C.violet : type === 'product' ? C.ok : type === 'module' ? C.brand : type === 'feature' ? C.warn : type === 'term' || type === 'rule' ? C.idle : type === 'role' ? C.violet : type === 'system' ? C.err : C.idle)
      const cx = 240
      const cy = 190
      const radius = 150
      const positions = new Map()
      shownNodes.forEach((node, index) => {
        const angle = -Math.PI / 2 + (2 * Math.PI * index) / Math.max(shownNodes.length, 1)
        positions.set(node.id, { x: cx + radius * Math.cos(angle), y: cy + radius * Math.sin(angle) })
      })
      const clickNode = (node) => {
        if (seed === node.id) {
          if (node.type === 'page' && node.refId) openPage(node.refId)
          else if (node.type === 'document' && node.meta && node.meta.relPath) openSourceFile(projectId, node.meta.relPath)
          else setSeed('')
          return
        }
        setSeed(node.id)
      }
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } }, [
        h('div', { key: 'bar', style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } }, [
          h('span', { key: 't', style: { fontSize: 12, color: C.sub } },
            seed ? '「' + ((byId.get(seed) || {}).name || seed) + '」的一跳邻居（' + shownNodes.length + ' 节点）' : '全图（' + shownNodes.length + ' 节点 · ' + shownEdges.length + ' 关系）'),
          h('span', { key: 'f1', style: { fontSize: 11, color: C.sub } }, '节点筛选'),
          h('select', {
            key: 's1', value: nodeTypeFilter, onChange: (ev) => setNodeTypeFilter(ev.target.value),
            style: { fontSize: 12, padding: '4px 6px', borderRadius: 6, border: '1px solid ' + C.border2, background: C.bg, color: C.text },
          }, nodeTypeOptions.map((opt) => h('option', { key: opt.value, value: opt.value }, opt.label))),
          h('span', { key: 'f2', style: { fontSize: 11, color: C.sub } }, '关系筛选'),
          h('select', {
            key: 's2', value: relationFilter, onChange: (ev) => setRelationFilter(ev.target.value),
            style: { fontSize: 12, padding: '4px 6px', borderRadius: 6, border: '1px solid ' + C.border2, background: C.bg, color: C.text },
          }, relationOptions.map((opt) => h('option', { key: opt.value, value: opt.value }, opt.label))),
          seed ? h(Btn, { key: 'b', small: true, onClick: () => setSeed('') }, '返回全图') : null,
        ]),
        h('svg', {
          key: 's', viewBox: '0 0 480 380', style: { width: '100%', maxHeight: 420, border: '1px solid ' + C.border, borderRadius: T.radius.box, background: C.layer1 },
        }, [
          ...shownEdges.map((edge) => {
            const from = positions.get(edge.from)
            const to = positions.get(edge.to)
            if (!from || !to) return null
            return h('line', {
              key: edge.id, x1: from.x, y1: from.y, x2: to.x, y2: to.y,
              stroke: C.border2, strokeWidth: 1,
            }, h('title', null, edge.relation + (edge.evidence ? '（' + edge.evidence + '）' : '')))
          }),
          ...shownNodes.map((node) => {
            const pos = positions.get(node.id)
            const tone = typeTone(node.type)
            return h('g', { key: node.id, style: { cursor: 'pointer' }, onClick: () => clickNode(node) }, [
              h('circle', { cx: pos.x, cy: pos.y, r: node.id === seed ? 12 : 9, fill: tone, stroke: C.layer1, strokeWidth: 2 }),
              h('text', {
                x: pos.x, y: pos.y + 24, textAnchor: 'middle',
                fontSize: 10, fill: C.sub,
              }, (node.name || node.type).slice(0, 12)),
              h('title', null, node.type + ' · ' + (node.name || node.refId || node.id)),
            ])
          }),
        ]),
        h('div', { key: 'hint', style: { fontSize: 11, color: C.sub } }, '点击节点查看其一跳邻居；再点一次打开页面或原文。关系词表由本体论预设类型约束，未归类关系以「related_to」登记待归类。'),
        h('div', { key: 'cq', style: Object.assign({}, card, { padding: 0, overflowX: 'auto' }) }, [
          h('div', { key: 't', style: { padding: '8px 12px', fontSize: 12, fontWeight: 600, color: C.sub, borderBottom: '1px solid ' + C.border } },
            '能力问题（CQ）清单 ' + (cqs.length ? '· ' + cqs.length + ' 条' : '· 暂无')),
          cqs.length
            ? h('table', { key: 'tb', style: { width: '100%', borderCollapse: 'collapse' } }, [
                h('thead', { key: 'h' }, h('tr', null, ['能力问题（本体论驱动）', '来源', '状态'].map((text) => h('th', { key: text, style: kbTh }, text)))),
                h('tbody', { key: 'b' }, cqs.map((cq) => h('tr', { key: cq.id }, [
                  h('td', { key: 'q', style: kbTd }, h('div', { style: { fontSize: 12 } }, cq.topic)),
                  h('td', { key: 's', style: kbTd }, h('span', { style: { fontSize: 11, color: C.sub } }, cqSourceLabel(cq.sourceKind) + (cq.sourceId ? ' · ' + cq.sourceId : ''))),
                  h('td', { key: 'c', style: kbTd }, h(Chip, { tone: cq.status === 'open' ? C.warn : C.ok }, cq.status === 'open' ? '待解决' : '已解决')),
                ]))),
              ])
            : h('div', { key: 'e', style: { padding: '8px 12px', fontSize: 11, color: C.sub } }, '问答未命中的问题、已登记缺口与发布页面会按本体论方法自动归纳为能力问题，用于指导后续资料补充。'),
        ]),
      ])
    }

    function KnowledgeChatPanel({ projectId, filters, tick, onChanged, onCompiled, openPage }) {
      const conversations = useApi(projectId ? '/projects/' + projectId + '/knowledge/ask/conversations?_=' + tick : '')
      const [conversationId, setConversationId] = useState('')
      const detail = useApi(projectId && conversationId ? '/projects/' + projectId + '/knowledge/ask/conversations/' + conversationId + '?_=' + tick : '')
      const [question, setQuestion] = useState('')
      const [busy, setBusy] = useState('')
      const [error, setError] = useState('')
      const input = { fontSize: 12, padding: 6, borderRadius: 6, border: '1px solid ' + C.border2, background: C.bg, color: C.text }
      async function send() {
        if (!question.trim()) return
        setBusy('ask')
        setError('')
        try {
          const result = await api('/projects/' + projectId + '/knowledge/ask', {
            method: 'POST',
            body: { question: question.trim(), applicationId: filters.applicationId || null, conversationId: conversationId || null },
          })
          setQuestion('')
          setConversationId(result.conversationId)
          conversations.reload()
          onChanged()
        } catch (err) {
          setError(err.message)
        } finally {
          setBusy('')
        }
      }
      async function feedback(qaId, helpful) {
        setBusy('fb-' + qaId)
        setError('')
        try {
          await api('/projects/' + projectId + '/knowledge/ask/' + qaId + '/feedback', { method: 'POST', body: { helpful } })
          detail.reload()
        } catch (err) {
          setError(err.message)
        } finally {
          setBusy('')
        }
      }
      async function gapJob(gapId) {
        setBusy('gap-' + gapId)
        setError('')
        try {
          await api('/projects/' + projectId + '/knowledge/gaps/' + gapId + '/job', { method: 'POST', body: {} })
          onChanged()
          onCompiled()
        } catch (err) {
          setError(err.message)
        } finally {
          setBusy('')
        }
      }
      const confidenceTone = (value) => (value >= 0.8 ? C.ok : value >= 0.6 ? C.warn : C.err)
      const confidenceLabel = (value) => (value >= 0.8 ? '高' : value >= 0.6 ? '中' : '低')
      const convRows = (conversations.data && conversations.data.conversations) || []
      const messages = (detail.data && detail.data.conversation && detail.data.conversation.messages) || []
      const currentTopic = detail.data && detail.data.conversation ? detail.data.conversation.topic : ''
      const bubble = (message, index) => {
        const mine = message.role === 'user'
        const qa = message.qa || null
        return h('div', { key: message.id || index, style: { display: 'flex', justifyContent: mine ? 'flex-end' : 'flex-start', marginBottom: 8 } }, [
          h('div', {
            key: 'b',
            style: {
              maxWidth: '92%', padding: '8px 10px', borderRadius: 10, fontSize: 12, lineHeight: 1.55,
              background: mine ? C.brand : C.layer1, color: mine ? '#fff' : C.text,
              border: mine ? 'none' : '1px solid ' + C.border,
            },
          }, [
            mine ? h('div', { key: 't' }, message.content) : h('div', { key: 't' }, renderDocument(message.content)),
            qa ? h('div', { key: 'm', style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginTop: 6 } }, [
              qa.confidence != null ? h(Chip, { key: 'c', tone: confidenceTone(qa.confidence) }, '置信度 ' + confidenceLabel(qa.confidence)) : null,
              (qa.citations || []).map((citation, cIndex) => h('div', { key: 'ci' + cIndex, style: { display: 'flex', gap: 4, alignItems: 'center', flexBasis: '100%', fontSize: 11 } }, [
                h('code', { key: 'n', style: { color: mine ? '#fff' : C.sub } }, '[' + (cIndex + 1) + ']'),
                citation.type === 'page'
                  ? h(Btn, { key: 'p', small: true, onClick: () => openPage(citation.pageId) }, '《' + citation.title + '》V' + citation.version)
                  : h('span', { key: 's', style: { color: mine ? '#fff' : C.sub } }, citation.title || citation.relPath),
                citation.type === 'chunk'
                  ? h(Btn, { key: 'o', small: true, onClick: () => openSourceFile(projectId, citation.relPath) }, '原文')
                  : null,
              ])),
              (qa.gaps || []).map((gap) => h('div', { key: gap.id, style: { display: 'flex', gap: 6, alignItems: 'center', flexBasis: '100%', fontSize: 11 } }, [
                h(Chip, { key: 't', tone: C.warn }, '缺口 · ' + gap.topic),
                h(Btn, { key: 'j', small: true, busy: busy === 'gap-' + gap.id, onClick: () => gapJob(gap.id) }, '转编译任务'),
              ])),
              h('div', { key: 'f', style: { display: 'flex', gap: 6, alignItems: 'center', fontSize: 11 } }, [
                h('span', { key: 'l', style: { color: mine ? '#fff' : C.sub } }, '有帮助吗？'),
                h(Btn, {
                  key: 'y', small: true, tone: qa.feedback === 'helpful' ? 'primary' : undefined,
                  busy: busy === 'fb-' + qa.id, onClick: () => feedback(qa.id, true),
                }, '有帮助'),
                h(Btn, {
                  key: 'n', small: true, tone: qa.feedback === 'unhelpful' ? 'primary' : undefined,
                  busy: busy === 'fb-' + qa.id, onClick: () => feedback(qa.id, false),
                }, '无帮助'),
              ]),
            ]) : null,
          ]),
        ])
      }
      return h('div', {
        key: 'chat',
        style: {
          display: 'flex', flexDirection: 'column', gap: 8, width: 380, flexShrink: 0, alignSelf: 'flex-start',
          position: 'sticky', top: 8, maxHeight: 'calc(100vh - 220px)',
          background: C.layer1, border: '1px solid ' + C.border, borderRadius: T.radius.card, padding: 10, boxShadow: C.shadow,
        },
      }, [
        h('div', { key: 'head', style: { display: 'flex', gap: 6, alignItems: 'center' } }, [
          h('strong', { key: 't', style: { fontSize: 13, flex: 1 } }, '知识问答'),
          h('span', { key: 'topic', style: { fontSize: 11, color: C.sub, flex: 2, textAlign: 'right', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, currentTopic || '新话题'),
          h(Btn, {
            key: 'new', small: true, onClick: () => { setConversationId(''); setQuestion('') },
          }, '新话题'),
        ]),
        h('select', {
          key: 'conv',
          value: conversationId,
          onChange: (event) => setConversationId(event.target.value),
          style: Object.assign({}, input, { width: '100%' }),
        }, [h('option', { key: '', value: '' }, '＋ 开始新话题')].concat(convRows.map((item) =>
          h('option', { key: item.id, value: item.id }, (item.topic || '（无主题）') + ' · ' + item.messageCount + ' 条 · ' + fmt(item.updatedAt))))),
        h('div', {
          key: 'messages',
          style: { flex: 1, overflowY: 'auto', minHeight: 260, maxHeight: '46vh', padding: '4px 2px' },
        }, messages.length
          ? messages.map(bubble)
          : h(Empty, { key: 'e', text: '向知识库提问，可围绕一个主题持续追问。' })),
        error ? h(Notice, { key: 'er', text: error, tone: 'error' }) : null,
        h('div', { key: 'input', style: { display: 'flex', gap: 6 } }, [
          h('input', {
            key: 'i', placeholder: '提问（回车发送）', value: question,
            onChange: (event) => setQuestion(event.target.value),
            onKeyDown: (event) => { if (event.key === 'Enter') send() },
            style: Object.assign({ flex: 1, minWidth: 0 }, input),
          }),
          h(Btn, { key: 'go', tone: 'primary', busy: busy === 'ask', disabled: !question.trim(), onClick: send }, '发送'),
        ]),
      ])
    }

    function KnowledgeAskView({ projectId, filters, setFilters, tick, onCompiled, openPage }) {
      const history = useApi(projectId ? '/projects/' + projectId + '/knowledge/ask/history?_=' + tick : '')
      const gaps = useApi(projectId ? '/projects/' + projectId + '/knowledge/gaps?_=' + tick : '')
      const [busy, setBusy] = useState('')
      const [error, setError] = useState('')
      async function gapJob(gapId) {
        setBusy('gap-' + gapId)
        setError('')
        try {
          await api('/projects/' + projectId + '/knowledge/gaps/' + gapId + '/job', { method: 'POST', body: {} })
          gaps.reload()
          onCompiled()
        } catch (err) {
          setError(err.message)
        } finally {
          setBusy('')
        }
      }
      async function feedback(qaId, helpful) {
        setBusy('fb-' + qaId)
        setError('')
        try {
          await api('/projects/' + projectId + '/knowledge/ask/' + qaId + '/feedback', { method: 'POST', body: { helpful } })
          history.reload()
        } catch (err) {
          setError(err.message)
        } finally {
          setBusy('')
        }
      }
      const confidenceTone = (value) => (value >= 0.8 ? C.ok : value >= 0.6 ? C.warn : C.err)
      const confidenceLabel = (value) => (value >= 0.8 ? '高' : value >= 0.6 ? '中' : '低')
      const historyRows = (history.data && history.data.history) || []
      const gapRows = (gaps.data && gaps.data.gaps) || []
      const gapHead = ['缺口主题', '来源问题', '问过次数', '状态', '操作']
      const histHead = ['问题', '置信度', '提问时间', '反馈']
      return h('div', { style: { display: 'flex', gap: 14, alignItems: 'flex-start', flexWrap: 'wrap' } }, [
        h('div', { key: 'left', style: { flex: 1, minWidth: 480, display: 'flex', flexDirection: 'column', gap: 12 } }, [
          error ? h(Notice, { key: 'e', text: error, tone: 'error' }) : null,
          h('div', { key: 'gaps', style: Object.assign({}, card, { padding: 0, overflow: 'hidden' }) }, [
            h('div', { key: 't', style: { padding: '10px 12px', fontWeight: 600, fontSize: 13, borderBottom: '1px solid ' + C.border } }, '知识缺口（' + gapRows.length + '）'),
            !gaps.data ? h('div', { key: 'l', style: { padding: 12 } }, h(Spinner)) : gapRows.length
              ? h('div', { key: 'wrap', style: { overflowX: 'auto' } },
                  h('table', { style: { width: '100%', borderCollapse: 'collapse' } }, [
                    h('thead', { key: 'h' }, h('tr', null, gapHead.map((text) => h('th', { key: text, style: kbTh }, text)))),
                    h('tbody', { key: 'b' }, gapRows.map((gap) => h('tr', { key: gap.id }, [
                      h('td', { key: 't', style: kbTd }, h(Chip, { tone: gap.status === 'open' ? C.warn : C.ok }, gap.topic)),
                      h('td', { key: 'q', style: Object.assign({}, kbTd, kbMuted) }, gap.question || '—'),
                      h('td', { key: 'n', style: Object.assign({}, kbTd, kbMuted) }, gap.askCount + ' 次'),
                      h('td', { key: 's', style: kbTd }, h(Chip, { tone: gap.status === 'open' ? C.warn : C.idle }, gap.status === 'open' ? '未关闭' : '已关闭')),
                      h('td', { key: 'x', style: kbTd }, gap.status === 'open'
                        ? h(Btn, { small: true, busy: busy === 'gap-' + gap.id, onClick: () => gapJob(gap.id) }, '转编译任务')
                        : h('span', { style: kbMuted }, '—')),
                    ]))),
                  ]))
              : h('div', { key: 'e', style: { padding: '12px' } }, h(Empty, { text: '还没有知识缺口。问答未覆盖或低置信度的问题会自动归集到这里。' })),
          ]),
          h('div', { key: 'hist', style: Object.assign({}, card, { padding: 0, overflow: 'hidden' }) }, [
            h('div', { key: 't', style: { padding: '10px 12px', fontWeight: 600, fontSize: 13, borderBottom: '1px solid ' + C.border } }, '问答历史（' + historyRows.length + '）'),
            !history.data ? h('div', { key: 'l', style: { padding: 12 } }, h(Spinner)) : historyRows.length
              ? h('div', { key: 'wrap', style: { overflowX: 'auto' } },
                  h('table', { style: { width: '100%', borderCollapse: 'collapse' } }, [
                    h('thead', { key: 'h' }, h('tr', null, histHead.map((text) => h('th', { key: text, style: kbTh }, text)))),
                    h('tbody', { key: 'b' }, historyRows.map((row) => h('tr', { key: row.id }, [
                      h('td', { key: 'q', style: Object.assign({}, kbTd, { minWidth: 220 }) }, row.question),
                      h('td', { key: 'c', style: kbTd }, h(Chip, { tone: confidenceTone(row.confidence) }, confidenceLabel(row.confidence))),
                      h('td', { key: 'd', style: Object.assign({}, kbTd, kbMuted) }, fmt(row.createdAt)),
                      h('td', { key: 'f', style: kbTd }, h('div', { style: { display: 'flex', gap: 6 } }, [
                        h(Btn, {
                          small: true, tone: row.feedback === 'helpful' ? 'primary' : undefined,
                          busy: busy === 'fb-' + row.id, onClick: () => feedback(row.id, true),
                        }, '有帮助'),
                        h(Btn, {
                          small: true, tone: row.feedback === 'unhelpful' ? 'primary' : undefined,
                          busy: busy === 'fb-' + row.id, onClick: () => feedback(row.id, false),
                        }, '无帮助'),
                      ])),
                    ]))),
                  ]))
              : h('div', { key: 'e', style: { padding: '12px' } }, h(Empty, { text: '还没有问答记录。' })),
          ]),
        ]),
        h(KnowledgeChatPanel, { key: 'chat', projectId, filters, tick, onChanged: () => { history.reload(); gaps.reload() }, onCompiled, openPage }),
      ])
    }

    function KnowledgeJobsView({ projectId, tick, onCompiled, openPage }) {
      const list = useApi(projectId ? '/projects/' + projectId + '/wiki/jobs?_=' + tick : '')
      const apps = useApi(projectId ? '/projects/' + projectId + '/applications' : '')
      const [applicationId, setApplicationId] = useState('')
      const [busy, setBusy] = useState('')
      const [error, setError] = useState('')
      const [notice, setNotice] = useState('')
      const appOptions = ((apps.data && apps.data.applications) || []).map((item) => ({ value: item.id, label: item.name }))
      const jobs = (list.data && list.data.jobs) || []
      const active = jobs.some((job) => job.status === 'queued' || job.status === 'running')
      useEffect(() => {
        if (!active) return undefined
        const timer = window.setInterval(() => { if (list.reload) list.reload() }, 3000)
        return () => window.clearInterval(timer)
      }, [active])
      async function run(label, task) {
        setBusy(label)
        setError('')
        setNotice('')
        try {
          await task()
          list.reload()
        } catch (err) {
          setError(err.message)
        } finally {
          setBusy('')
        }
      }
      const stepTone = (status) => (status === 'done' ? C.ok : status === 'running' ? C.brand : status === 'failed' ? C.err : C.idle)
      const stepLabel = (status) => ({ done: '完成', running: '进行中', failed: '失败', pending: '待开始' })[status] || status
      const head = ['任务', '范围', '状态', '进展步骤', '创建时间', '操作']
      const statsText = (job) => {
        const stats = job.stats || {}
        if (stats.gapId) return '缺口「' + (stats.topic || stats.gapId) + '」'
        return '源文档 ' + (stats.sources != null ? stats.sources : job.sourceIds.length) + ' · 页面 ' + (stats.pages != null ? stats.pages : job.pages.length) + (stats.drafts != null ? ' · 草稿 ' + stats.drafts : '') + (stats.published != null ? ' · 已发布 ' + stats.published : '')
      }
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } }, [
        h('div', { key: 'new', style: Object.assign({}, rowCss, { flexWrap: 'wrap' }) }, [
          kbSelect(applicationId, setApplicationId, appOptions, '按产品范围（可选）'),
          h(Btn, {
            key: 'c', tone: 'primary', busy: busy === 'create',
            onClick: () => run('create', async () => {
              await api('/projects/' + projectId + '/wiki/jobs', { method: 'POST', body: { trigger: 'manual', applicationId: applicationId || null } })
              setNotice('编译任务已创建（排队）。点击「启动」后内核按源文档结构生成页面草稿。')
              onCompiled()
            }),
          }, '创建编译任务'),
          h('span', { key: 'h', style: kbMuted }, '也可以在源文档 / Wiki 页面视图勾选范围后发起。'),
          active ? h(Chip, { key: 'p', tone: C.brand }, '任务进行中，每 3 秒自动刷新') : null,
        ]),
        error ? h(Notice, { key: 'e', text: error, tone: 'error' }) : null,
        notice ? h(Notice, { key: 'n', text: notice, tone: 'ok' }) : null,
        !list.data ? h(Spinner, { key: 'l' }) : !jobs.length
          ? h(Empty, { key: 'empty' }, '还没有编译任务。选择源文档或产品范围发起编译，任务草稿由人工确认后发布。')
          : h('div', { key: 'wrap', style: Object.assign({}, card, { padding: 0, overflowX: 'auto' }) },
              h('table', { style: { width: '100%', borderCollapse: 'collapse' } }, [
                h('thead', { key: 'h' }, h('tr', null, head.map((text) => h('th', { key: text, style: kbTh }, text)))),
                h('tbody', { key: 'b' }, jobs.map((job) => h('tr', { key: job.id }, [
                  h('td', { key: 'i', style: kbTd }, h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' } }, [
                    h('code', { key: 'c', style: { fontSize: T.font.meta, color: C.sub } }, job.id),
                    h(Chip, { key: 't', tone: C.idle }, KB_JOB_TRIGGERS[job.trigger] || job.trigger),
                  ])),
                  h('td', { key: 'r', style: Object.assign({}, kbTd, { minWidth: 180 }) }, h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4 } }, [
                    h('span', { key: 's', style: { fontSize: T.font.meta } }, statsText(job)),
                    job.applicationId ? h('code', { key: 'a', style: { fontSize: T.font.meta, color: C.sub } }, job.applicationId) : null,
                    job.pages.length ? h('div', { key: 'p', style: { display: 'flex', gap: 6, flexWrap: 'wrap' } }, job.pages.map((page) =>
                      h('span', { key: page.id, style: { fontSize: 11, display: 'flex', gap: 4, alignItems: 'center' } }, [
                        h('span', {
                          key: 't', style: { color: page.status === 'missing' ? C.sub : C.brand, cursor: page.status === 'missing' ? 'default' : 'pointer' },
                          onClick: () => { if (page.status !== 'missing') openPage(page.id) },
                        }, page.title),
                        page.status !== 'missing' ? h(Chip, { key: 's', tone: kbStatusTone(page.status) }, page.statusLabel || kbLabel(KB_PAGE_STATUSES, page.status)) : null,
                      ]))) : null,
                  ])),
                  h('td', { key: 's', style: kbTd }, h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4 } }, [
                    h(Chip, { key: 'st', tone: kbStatusTone(job.status) }, job.statusLabel || kbLabel(KB_JOB_STATUSES, job.status)),
                    job.error ? h('span', { key: 'er', style: { fontSize: T.font.meta, color: C.err } }, job.error) : null,
                  ])),
                  h('td', { key: 'x', style: kbTd }, h('div', { key: 'steps', style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
                    (job.steps || []).map((step) => h('span', {
                      key: step.seq,
                      title: step.detail || step.name,
                      style: { fontSize: 11, display: 'flex', gap: 4, alignItems: 'center' },
                    }, [
                      h('span', { key: 'd', style: { width: 7, height: 7, borderRadius: '50%', background: stepTone(step.status), display: 'inline-block' } }),
                      h('span', { key: 'n', style: { color: C.sub } }, step.name + (step.status === 'done' ? '' : ' · ' + stepLabel(step.status))),
                    ])))),
                  h('td', { key: 'd', style: Object.assign({}, kbTd, kbMuted) }, job.createdAt ? fmt(job.createdAt) : '—'),
                  h('td', { key: 'a', style: kbTd }, h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } }, [
                    (job.status === 'queued' || job.status === 'failed')
                      ? h(Btn, {
                          key: 'st', small: true, tone: 'primary', busy: busy === 'start-' + job.id,
                          onClick: () => run('start-' + job.id, () => api('/projects/' + projectId + '/wiki/jobs/' + job.id + '/start', { method: 'POST', body: {} })),
                        }, '启动')
                      : null,
                    job.status === 'failed' && job.error !== '已取消'
                      ? h(Btn, {
                          key: 'rt', small: true, busy: busy === 'retry-' + job.id,
                          onClick: () => run('retry-' + job.id, () => api('/projects/' + projectId + '/wiki/jobs/' + job.id + '/retry', { method: 'POST', body: {} })),
                        }, '重试')
                      : null,
                    job.status === 'queued'
                      ? h(Btn, {
                          key: 'cc', small: true, danger: true, busy: busy === 'cancel-' + job.id,
                          onClick: () => run('cancel-' + job.id, () => api('/projects/' + projectId + '/wiki/jobs/' + job.id + '/cancel', { method: 'POST', body: {} })),
                        }, '取消')
                      : null,
                    job.status === 'review'
                      ? h(Btn, {
                          key: 'pb', small: true, tone: 'primary', busy: busy === 'pub-' + job.id,
                          onClick: () => run('pub-' + job.id, async () => {
                            const result = await api('/projects/' + projectId + '/wiki/jobs/' + job.id + '/publish', { method: 'POST', body: {} })
                            setNotice('已发布 ' + (result.pages || []).length + ' 个页面。')
                            onCompiled()
                          }),
                        }, '发布页面')
                      : null,
                  ])),
                ]))),
              ])),
      ])
    }

    function KnowledgePanel({ projectId }) {
      const [tab, setTab] = useState('sources')
      const [filters, setFilters] = useState({ origin: '', applicationId: '', status: '', pageType: '', q: '' })
      const [tick, setTick] = useState(0)
      const [pageId, setPageId] = useState('')
      const coverage = useApi(projectId ? '/projects/' + projectId + '/knowledge/coverage?_=' + tick : '')
      const setFilter = (key) => (value) => setFilters((prev) => Object.assign({}, prev, { [key]: value }))
      const bump = () => setTick((value) => value + 1)
      const tabs = [
        { key: 'sources', label: '源文档' },
        { key: 'pages', label: 'Wiki 页面' },
        { key: 'tree', label: '主题' },
        { key: 'graph', label: '图谱' },
        { key: 'ask', label: '问答' },
        { key: 'jobs', label: '编译任务' },
      ]
      const stats = coverage.data || {}
      const viewProps = { projectId, filters, setFilters: setFilter, tick, onCompiled: bump, openPage: setPageId }
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } }, [
        h('div', { key: 'head', style: { display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' } }, [
          h(SegmentedTabs, { key: 't', items: tabs, value: tab, onChange: setTab }),
          stats.sources ? h('span', { key: 'c', style: { fontSize: 11, color: C.sub } },
            '源文档 ' + stats.sources.total + ' · Wiki 页面 ' + (stats.pages ? stats.pages.total : 0) + ' · 缺口 ' + (stats.gaps ? stats.gaps.length : 0)) : null,
        ]),
        tab === 'sources' ? h(KnowledgeSourcesView, Object.assign({ key: 'sources' }, viewProps)) : null,
        tab === 'pages' ? h(KnowledgePagesView, Object.assign({ key: 'pages' }, viewProps)) : null,
        tab === 'tree' ? h(KnowledgeTreeView, { key: 'tree', projectId, tick, openPage: setPageId }) : null,
        tab === 'graph' ? h(KnowledgeGraphView, { key: 'graph', projectId, tick, openPage: setPageId }) : null,
        tab === 'ask' ? h(KnowledgeAskView, Object.assign({ key: 'ask' }, viewProps)) : null,
        tab === 'jobs' ? h(KnowledgeJobsView, { key: 'jobs', projectId, tick, onCompiled: bump, openPage: setPageId }) : null,
        pageId ? h(WikiPageModal, { key: 'modal', projectId, pageId, tick, onClose: () => setPageId(''), onChanged: bump }) : null,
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

      async function previewFile(item) {
        try {
          openArtifactInBrowser(requirementId, 'output', { id: item.id })
        } catch (error) {
          onError(error.message)
        }
      }

      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } }, [
        h('div', { key: 'head', style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } }, [
          h('span', { key: 'n', style: { fontSize: 12, color: C.sub } }, '产物文件 ' + outputs.length + ' 个 · 存放在会话工作区'),
          h('span', { key: 's', style: { fontSize: 11, color: sessionId ? C.ok : C.warn } },
            sessionId ? '预览在新标签页打开' : '预览不需要绑定会话'),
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
                  ? h(Btn, { key: 'o', small: true, onClick: () => onOpen(item) }, '编辑')
                  : null,
                h(Btn, { key: 'v', small: true, onClick: () => previewFile(item) }, '预览'),
              ])))
          : h(Empty, { key: 'e', text: '还没有产物文件。生成分析、原型或说明书后会自动落盘。' }),
      ])
    }

    function Artifacts({ detail, projectId, onRefresh, onError, busy }) {
      const [reason, setReason] = useState('')
      const [manualGrade, setManualGrade] = useState('')
      const [error, setError] = useState('')
      const [previewBusy, setPreviewBusy] = useState(false)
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
        setPreviewBusy(true)
        try {
          openPreview(previewPathOf('spec', { id: latestSpec.id, annotated: true }))
        } catch (err) {
          setError(err.message)
        } finally {
          setPreviewBusy(false)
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
          ? (() => {
              const q = latestSpec.quality || null
              const qTone = !q ? C.idle : q.conclusion === 'pass' ? C.ok : C.warn
              const qText = !q ? '未质检' : q.conclusion === 'pass' ? '质检通过' : '需修改 · ' + (q.blockers || 0) + ' 项阻断'
              const passed = Boolean(q && q.conclusion === 'pass')
              const findings = q && Array.isArray(q.findings) ? q.findings : []
              const blockers = findings.filter((item) => item.level === 'blocker')
              const warnings = findings.filter((item) => item.level !== 'blocker')
              const gapPrompt = '说明书质检有阻断项，请先使用 prd-analysis 对照最新分析版本补齐，再以 update_analysis 提案提交：'
                + blockers.map((item) => item.location + '：' + item.issue).join('；')
                + '。补齐后重新生成说明书并用 prd-quality 质检。'
              return h('div', { key: 'spec', style: { display: 'flex', flexDirection: 'column', gap: 6 } }, [
                h('div', { key: 'row', style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' } }, [
                  h('span', { key: 'l', style: { fontSize: 11, color: C.sub } }, '说明书 V' + latestSpec.version + ' · ' + latestSpec.status),
                  h(Chip, { key: 'q', tone: qTone }, qText),
                  q && q.suggestions ? h('span', { key: 'sug', style: { fontSize: 11, color: C.sub } }, '建议 ' + q.suggestions + ' 项') : null,
                  h(Btn, { key: 'v', busy: previewBusy, onClick: openSpec }, '预览'),
                  h(Btn, { key: 'va', onClick: () => openPreview(previewPathOf('spec', { id: latestSpec.id })), title: '打开原始页面（不带标注）' }, '原版'),
                  h(Btn, {
                    key: 'qc', busy: busy === 'spec-quality',
                    onClick: () => act('spec-quality', () => api('/requirements/' + detail.requirement.id + '/actions', {
                      method: 'POST',
                      body: { action: 'run_spec_quality', payload: { specId: latestSpec.id }, summary: '重新质检说明书' },
                    })),
                  }, '重新质检'),
                  blockers.length
                    ? h(Btn, {
                        key: 'gap',
                        busy: busy === 'gap-fix',
                        onClick: () => act('gap-fix', () => api('/session/say', {
                          method: 'POST',
                          body: { requirementId: detail.requirement.id, stage: 'analysis', text: gapPrompt },
                        })),
                      }, '去补齐分析')
                    : null,
                  latestSpec.status !== 'published'
                    ? h(Btn, {
                        key: 'pub', tone: 'primary', busy: busy === 'spec-publish', disabled: !passed,
                        title: passed ? '' : '质检未通过，不能发布',
                        onClick: () => act('spec-publish', () => api('/requirements/' + detail.requirement.id + '/actions', {
                          method: 'POST',
                          body: { action: 'publish_spec', payload: { specId: latestSpec.id }, summary: '发布说明书' },
                        })),
                      }, '发布')
                    : null,
                ]),
                blockers.length
                  ? h('div', { key: 'blockers', style: { display: 'flex', flexDirection: 'column', gap: 2 } },
                    blockers.map((item, index) => h('div', { key: 'b' + index, style: { fontSize: 11, color: C.err } },
                      '【阻断】' + item.location + ' · ' + item.issue)))
                  : null,
                warnings.length
                  ? h('div', { key: 'warnings', style: { display: 'flex', flexDirection: 'column', gap: 2 } },
                    warnings.slice(0, 3).map((item, index) => h('div', { key: 'w' + index, style: { fontSize: 11, color: C.sub } },
                      '【建议】' + item.location + ' · ' + item.issue)))
                  : null,
                (q && Array.isArray(q.checks) ? q.checks : []).filter((item) => item.id === 'ANN-01' || item.id === 'ANN-02').map((item) =>
                  h('div', { key: 'ann-' + item.id, style: { fontSize: 11, color: item.ok ? C.sub : C.warn } },
                    '【标注】' + (item.detail || (item.ok ? '标注副本正常' : '标注副本异常'))))
              ])
            })()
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

    /**
     * One value in view state; clicking 编辑 swaps in an input. Saves exactly
     * that field and keeps the old value on failure.
     */
    function InlineField({ label, value, type = 'text', multiline = false, disabled = false, hint = '', options = null, format = null, compact = false, onSave }) {
      const [editing, setEditing] = useState(false)
      const [draft, setDraft] = useState(value == null ? '' : String(value))
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState('')
      useEffect(() => { if (!editing) setDraft(value == null ? '' : String(value)) }, [value, editing])
      async function save() {
        setBusy(true); setError('')
        try {
          await onSave(draft)
          setEditing(false)
        } catch (err) {
          setError(err.message)
        } finally {
          setBusy(false)
        }
      }
      const shown = value == null || value === '' ? '未填写' : (format ? format(value) : String(value))
      return h('div', {
        style: {
          display: 'flex',
          flexDirection: 'column',
          gap: 4,
          padding: compact ? 0 : '6px 0',
          borderBottom: compact ? 'none' : '1px solid ' + C.border,
          minWidth: 0,
        },
      }, [
        compact ? null : h('div', { key: 'l', style: { fontSize: 11, color: C.sub } }, label),
        editing
          ? h('div', { key: 'e', style: { display: 'flex', flexDirection: 'column', gap: 6 } }, [
              options
                ? h('select', { value: draft, onChange: (e) => setDraft(e.target.value), style: Object.assign({ width: '100%' }, inputCss) },
                    [h('option', { key: '', value: '' }, '（未指定）')].concat(options.map((item) => h('option', { key: item.value, value: item.value }, item.label))))
                : multiline
                  ? h('textarea', { rows: 3, value: draft, onChange: (e) => setDraft(e.target.value), style: Object.assign({ width: '100%' }, inputCss) })
                  : h('input', { type, value: draft, onChange: (e) => setDraft(e.target.value), style: Object.assign({ width: '100%' }, inputCss) }),
              h('div', { style: rowCss }, [
                h(Btn, { key: 's', small: true, tone: 'primary', busy, onClick: save }, '保存'),
                h(Btn, { key: 'c', small: true, disabled: busy, onClick: () => { setEditing(false); setError('') } }, '取消'),
                error ? h('span', { key: 'err', style: { fontSize: 11, color: C.err } }, error) : null,
              ]),
            ])
          : h('div', { key: 'v', style: rowCss }, [
              h('span', { style: { fontSize: 13, color: value ? C.text : C.sub, minWidth: 0, overflowWrap: 'anywhere' }, title: shown }, shown),
              h('span', { key: 'sp', style: { flex: 1 } }),
              disabled ? null : h(Btn, { key: 'x', small: true, onClick: () => setEditing(true) }, '编辑'),
            ]),
        hint ? h('div', { key: 'h', style: { fontSize: 11, color: C.sub } }, hint) : null,
      ])
    }

    function IterationDetailPage({ iterationId, projectId, onBack, onPlan, onDetail, onManage }) {
      const detail = useApi('/projects/' + projectId + '/iterations/' + iterationId)
      const analysis = useApi('/iterations/' + iterationId + '/analysis')
      const specs = useApi('/iterations/' + iterationId + '/specs')
      const [notice, setNotice] = useState(null)
      const [busy, setBusy] = useState('')
      const [meta, setMeta] = useState({ purpose: '', scope: {}, roles: {} })
      const [advanceTo, setAdvanceTo] = useState('')
      const [selected, setSelected] = useState([])
      const [batch, setBatch] = useState('')
      const [batchField, setBatchField] = useState('')
      const [batchDate, setBatchDate] = useState('')
      const [showBasic, setShowBasic] = useState(false)

      useEffect(() => {
        if (!detail.data) return
        const it = detail.data.iteration || {}
        setMeta({ purpose: it.purpose || '', scope: it.scope || {}, roles: it.roles || {} })
      }, [detail.data])

      function reloadAll() {
        if (detail.reload) detail.reload()
        if (analysis.reload) analysis.reload()
        if (specs.reload) specs.reload()
      }

      async function run(key, task) {
        setBusy(key); setNotice(null)
        try {
          await task()
          reloadAll()
        } catch (err) {
          setNotice({ text: err.message, tone: 'error' })
        } finally {
          setBusy('')
        }
      }

      const it = detail.data ? detail.data.iteration || {} : null
      const ds = detail.data || {}
      const metrics = ds.metrics || {}
      const coverage = ds.coverage || {}
      const distribution = ds.statusDistribution || []
      const milestones = ds.milestones || []
      const blockerItems = ds.blockerItems || []
      const rows = ds.requirements || []
      const specList = specs.data ? specs.data.specs || [] : []
      const stat = analysis.data ? analysis.data.analysis || analysis.data : null
      const locked = it ? it.status !== 'planning' : false
      const planned = ds.plannedDays || 0
      const capacity = it ? it.capacityDays : 0
      const selectedIds = selected.filter((id) => rows.some((item) => item.id === id))
      const allSelected = rows.length > 0 && selectedIds.length === rows.length
      const overdueMilestones = milestones.filter((item) => item.state === 'overdue').length
      const highBlockers = blockerItems.filter((item) => item.level === 'high').length
      const iterationQuality = ds.quality || null
      const iterationQualityGap = iterationQuality
        ? [
            iterationQuality.blocked.length ? '需修改 ' + iterationQuality.blocked.length : '',
            iterationQuality.unchecked.length ? '未质检 ' + iterationQuality.unchecked.length : '',
            iterationQuality.unpublished.length ? '未发布 ' + iterationQuality.unpublished.length : '',
          ].filter(Boolean).join(' · ')
        : ''
      const iterationQualityReady = Boolean(iterationQuality && iterationQuality.ready)
      const iterationQualityHint = iterationQualityReady ? '' : '纳入需求的说明书质检未全部通过，修复后再发布'

      function toggle(id) {
        setSelected((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : prev.concat(id)))
      }
      function toggleAll() {
        setSelected(allSelected ? [] : rows.map((item) => item.id))
      }

      async function saveBasic(key, value) {
        await api('/projects/' + projectId + '/iterations/' + iterationId, { method: 'PUT', body: { [key]: value } })
        if (detail.reload) detail.reload()
        if (analysis.reload) analysis.reload()
      }

      async function saveMeta(patch) {
        const next = Object.assign({ purpose: meta.purpose, roles: meta.roles, scope: meta.scope }, patch)
        setMeta(next)
        await api('/iterations/' + iterationId + '/meta', { method: 'POST', body: next })
        if (detail.reload) detail.reload()
      }

      async function submitProgress() {
        if (!selectedIds.length) throw new Error('先勾选要维护的需求')
        if (!batchField) throw new Error('先选择里程碑节点')
        if (!batchDate) throw new Error('先选择完成日期')
        await run('batch', async () => {
          const body = await api('/projects/' + projectId + '/iterations/' + iterationId + '/milestones', {
            method: 'POST',
            body: { requirementIds: selectedIds, field: batchField, date: batchDate },
          })
          setBatch('')
          setNotice({
            text: '批量维护进展：成功 ' + (body.succeeded || 0) + ' 条，失败 ' + (body.failed || 0) + ' 条' +
              ((body.results || []).filter((item) => !item.ok).map((item) => ' · ' + (item.code || item.id) + '：' + item.error).join('')),
            tone: body.failed ? 'warn' : 'ok',
          })
        })
      }

      async function submitStatus() {
        if (!advanceTo) throw new Error('先选择目标状态')
        await run('adv', async () => {
          const body = await api('/iterations/' + iterationId + '/advance', { method: 'POST', body: { to: advanceTo } })
          setBatch('')
          setAdvanceTo('')
          setNotice({ text: '统一更新状态：成功 ' + (body.succeeded || 0) + ' 条，失败 ' + (body.failed || 0) + ' 条', tone: body.failed ? 'warn' : 'ok' })
        })
      }

      function generateSpec() {
        return run('gen', async () => {
          const body = await api('/iterations/' + iterationId + '/specs', { method: 'POST', body: {} })
          const spec = body.spec || {}
          const missing = spec.missing || []
          const pdf = spec.formats && spec.formats.pdf
          setNotice(missing.length
            ? { text: '已生成 v' + spec.version + '，还有 ' + missing.length + ' 项缺失：' + missing.map((item) => item.label).join('；'), tone: 'warn' }
            : { text: '已生成 v' + spec.version + '，HTML / Markdown / Word' + (pdf && pdf.ok ? ' / PDF' : '') + ' 已登记到知识库。', tone: 'ok' })
        })
      }

      function remove(item) {
        return run('rm-' + item.id, async () => {
          await api('/requirements/' + item.id + '/iteration', { method: 'POST', body: {} })
          setNotice({ text: '已把「' + (item.code || item.title) + '」移出本迭代。', tone: 'ok' })
        })
      }

      const miniBar = (value, tone) => h('div', {
        key: 'bar',
        style: { flex: 1, height: 6, borderRadius: 3, background: C.border, overflow: 'hidden', minWidth: 60 },
      }, h('div', { style: { width: Math.max(0, Math.min(100, Number(value) || 0)) + '%', height: '100%', background: tone || C.brand } }))

      const metricCard = (label, value, sub) => h('div', { key: label, style: Object.assign({}, card, { padding: T.space.md, display: 'flex', flexDirection: 'column', gap: 4 }) }, [
        h('div', { key: 'l', style: { fontSize: T.font.meta, color: C.sub } }, label),
        h('div', { key: 'v', style: { fontSize: 22, fontWeight: 600, lineHeight: 1.2 } }, value),
        sub ? h('div', { key: 's', style: { fontSize: T.font.meta, color: C.sub } }, sub) : null,
      ])

      const th = { textAlign: 'left', fontWeight: 500, fontSize: T.font.meta, color: C.sub, padding: '0 10px', height: 34, borderBottom: '1px solid ' + C.border, whiteSpace: 'nowrap' }
      const td = { fontSize: T.font.small, padding: '8px 10px', borderBottom: '1px solid ' + C.border, verticalAlign: 'middle' }
      const muted = { fontSize: T.font.meta, color: C.sub }

      const statusRows = distribution.map((item) => {
        const max = distribution.reduce((value, entry) => Math.max(value, entry.count), 1)
        return h('div', { key: item.status, style: Object.assign({}, rowCss, { gap: 8 }) }, [
          h('span', { key: 's', style: { width: 100, fontSize: T.font.small } }, item.status),
          miniBar(Math.round((item.count / max) * 100), statusTone(item.status)),
          h('span', { key: 'c', style: { width: 24, textAlign: 'right', fontSize: T.font.small } }, String(item.count)),
        ])
      })

      const milestoneRows = milestones.slice(0, 8).map((item) => h('div', {
        key: item.requirementId + ':' + item.field,
        style: Object.assign({}, rowCss, { gap: 8, padding: '5px 0', borderBottom: '1px solid ' + C.border, cursor: item.requirementId && onDetail ? 'pointer' : 'default' }),
        onClick: () => { if (item.requirementId && onDetail) onDetail(item.requirementId) },
      }, [
        h('code', { key: 'c', style: { fontSize: T.font.meta, color: C.brand } }, item.code || '—'),
        h('span', { key: 'l', style: { flex: 1, fontSize: T.font.small } }, item.label),
        h('span', { key: 'd', style: muted }, item.actualDate || item.planDate || '未定'),
        h(Chip, { key: 's', tone: item.state === 'overdue' ? C.err : item.state === 'done' ? C.ok : C.warn }, item.state === 'overdue' ? '逾期' : item.state === 'done' ? '已完成' : '待办'),
      ]))

      const specRows = specList.map((spec) => {
        const formats = spec.formats || {}
        const fileLink = (format, text) => {
          const entry = formats[format]
          const disabled = entry && !entry.ok
          return h('a', {
            key: format,
            href: disabled ? undefined : absoluteHostUrl(API + '/iterations/' + iterationId + '/specs/' + spec.id + '/export?format=' + format),
            target: '_blank',
            rel: 'noopener',
            title: disabled ? (entry.reason || '该格式未生成') : '',
            style: { fontSize: T.font.meta, color: disabled ? C.sub : C.brand, pointerEvents: disabled ? 'none' : 'auto' },
          }, text + (disabled ? '（不可用）' : ''))
        }
        return h('tr', { key: spec.id }, [
          h('td', { key: 'v', style: td }, 'V' + spec.version),
          h('td', { key: 's', style: td }, h(Chip, { tone: spec.status === 'published' ? C.ok : C.warn }, spec.status + (spec.stale ? ' · 已过期' : ''))),
          h('td', { key: 'r', style: Object.assign({}, td, muted) }, (spec.requirementCount || 0) + ' 条需求'),
          h('td', { key: 't', style: Object.assign({}, td, muted) }, spec.publishedAt ? fmt(spec.publishedAt) : spec.createdAt ? fmt(spec.createdAt) : '—'),
          h('td', { key: 'x', style: td }, h('div', { style: Object.assign({}, rowCss, { gap: 8 }) }, [
            h(Btn, {
              key: 'pv', small: true,
              onClick: () => openPreview(previewPathOf('iteration-spec', { id: spec.id, annotated: true })),
            }, '预览'),
            h(Btn, {
              key: 'po', small: true,
              onClick: () => openPreview(previewPathOf('iteration-spec', { id: spec.id })),
              title: '打开原始页面（不带标注）',
            }, '原版'),
            fileLink('docx', 'Word'),
            fileLink('pdf', 'PDF'),
            fileLink('md', 'Markdown'),
            spec.status === 'published' ? null : h(Btn, {
              key: 'pub', small: true, tone: 'primary', busy: busy === 'pub-' + spec.id,
              disabled: !iterationQualityReady,
              title: iterationQualityHint,
              onClick: () => run('pub-' + spec.id, async () => {
                await api('/iterations/' + iterationId + '/specs/' + spec.id + '/publish', { method: 'POST', body: {} })
                setNotice({ text: 'v' + spec.version + ' 已发布。', tone: 'ok' })
              }),
            }, '发布'),
          ])),
        ])
      })

      const requirementRows = rows.map((item) => h('tr', { key: item.id }, [
        h('td', { key: 'ck', style: Object.assign({}, td, { width: 32 }) }, h('input', {
          type: 'checkbox',
          checked: selectedIds.includes(item.id),
          onChange: () => toggle(item.id),
        })),
        h('td', { key: 'c', style: Object.assign({}, td, { whiteSpace: 'nowrap' }) }, h('code', { style: { fontSize: T.font.meta, color: C.brand } }, item.code || '未编号')),
        h('td', { key: 't', style: Object.assign({}, td, { minWidth: 180 }) }, item.title),
        h('td', { key: 's', style: td }, h(Chip, { tone: statusTone(item.status) }, item.status)),
        h('td', { key: 'p', style: Object.assign({}, td, muted) }, item.priorityGrade || '—'),
        h('td', { key: 'pm', style: Object.assign({}, td, muted) }, item.productManager || '—'),
        h('td', { key: 'o', style: Object.assign({}, td, muted) }, item.ownerName || '—'),
        h('td', { key: 'm', style: td }, item.milestone && item.milestone.label
          ? h(Chip, { tone: item.milestone.state === 'overdue' ? C.err : item.milestone.state === 'done' ? C.ok : C.warn }, item.milestone.label + (item.milestone.at ? ' · ' + item.milestone.at : ''))
          : h('span', { style: muted }, '未安排')),
        h('td', { key: 'cov', style: td }, h('div', { style: Object.assign({}, rowCss, { gap: 4 }) }, [
          h(Chip, { key: 'a', tone: item.coverage && item.coverage.analysis ? C.ok : C.idle }, '分析'),
          h(Chip, { key: 'p', tone: item.coverage && item.coverage.prototype ? C.ok : C.idle }, '原型'),
        ])),
        h('td', { key: 'x', style: td }, h('div', { style: Object.assign({}, rowCss, { gap: 6, flexWrap: 'nowrap' }) }, [
          onDetail ? h(Btn, { key: 'd', small: true, onClick: () => onDetail(item.id) }, '查看详情') : null,
          onManage ? h(Btn, { key: 'w', small: true, onClick: () => onManage(item.id) }, '工作台') : null,
          h(Btn, { key: 'r', small: true, tone: 'danger', busy: busy === 'rm-' + item.id, onClick: () => remove(item) }, '移出'),
        ])),
      ]))

      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: T.space.lg, maxWidth: T.contentMax, width: '100%', margin: '0 auto' } }, [
        h('div', { key: 'head', style: Object.assign({}, card, { display: 'flex', flexDirection: 'column', gap: 8 }) }, [
          h('div', { key: 'r1', style: Object.assign({}, rowCss, { justifyContent: 'space-between' }) }, [
            h('div', { key: 'l', style: rowCss }, [
              h(Btn, { key: 'b', small: true, onClick: onBack }, '← 返回'),
              h('strong', { key: 'n', style: { fontSize: T.font.title } }, it ? it.name : '迭代详情'),
              it ? h(Chip, { key: 's', tone: it.status === 'released' ? C.ok : C.warn }, it.status) : null,
              h('span', { key: 'd', style: muted }, it ? (it.startDate || '未定') + ' → ' + (it.endDate || '未定') : ''),
            ]),
            h('div', { key: 'a', style: rowCss }, [
              h(Btn, { key: 'f', small: true, onClick: reloadAll }, '刷新'),
              h(Btn, { key: 'bp', small: true, disabled: locked || !rows.length, onClick: () => setBatch('progress') }, '批量维护进展'),
              h(Btn, { key: 'bs', small: true, disabled: locked || !rows.length, onClick: () => setBatch('status') }, '批量更新状态'),
              h(Btn, { key: 'g', small: true, tone: 'primary', busy: busy === 'gen', onClick: generateSpec }, '生成迭代说明书'),
              onPlan ? h(Btn, { key: 'p', small: true, onClick: onPlan }, '规划') : null,
            ]),
          ]),
          notice ? h(Notice, { key: 'msg', text: notice.text, tone: notice.tone }) : null,
        ]),
        h('div', { key: 'metrics', style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: T.space.md } }, [
          metricCard('容量占用', planned + ' / ' + capacity + ' 人日',
            metrics.utilization == null ? '容量未设置' : '利用率 ' + metrics.utilization + '%' + (ds.overCapacity ? ' · 已超容量' : '')),
          metricCard('交付进度', metrics.progress == null ? '—' : metrics.progress + '%',
            metrics.totalDays ? '用时 ' + metrics.usedDays + ' / 总 ' + metrics.totalDays + ' 天' : '未设置起止日期'),
          h('div', { key: 'cov', style: Object.assign({}, card, { padding: T.space.md, display: 'flex', flexDirection: 'column', gap: 6 }) }, [
            h('div', { key: 'l', style: { fontSize: T.font.meta, color: C.sub } }, '覆盖率'),
            h('div', { key: 'a', style: Object.assign({}, rowCss, { gap: 6 }) }, [
              h('span', { key: 'n', style: { fontSize: T.font.small, width: 60 } }, '需求分析'),
              miniBar(coverage.analysis ? coverage.analysis.pct : 0),
              h('span', { key: 'v', style: muted }, coverage.analysis ? coverage.analysis.done + '/' + coverage.analysis.total : '0/0'),
            ]),
            h('div', { key: 'p', style: Object.assign({}, rowCss, { gap: 6 }) }, [
              h('span', { key: 'n', style: { fontSize: T.font.small, width: 60 } }, '原型确认'),
              miniBar(coverage.prototype ? coverage.prototype.pct : 0),
              h('span', { key: 'v', style: muted }, coverage.prototype ? coverage.prototype.done + '/' + coverage.prototype.total : '0/0'),
            ]),
            h('div', { key: 's', style: Object.assign({}, rowCss, { gap: 6 }) }, [
              h('span', { key: 'n', style: { fontSize: T.font.small, width: 60 } }, '说明书'),
              coverage.spec && coverage.spec.published
                ? h(Chip, { key: 'c', tone: C.ok }, '已发布 V' + coverage.spec.version)
                : h(Chip, { key: 'c', tone: C.warn }, '未发布'),
            ]),
          ]),
          metricCard('需求完成', metrics.completionRate == null ? '—' : metrics.completionRate + '%',
            '已完成 ' + (metrics.doneCount || 0) + ' / 共 ' + (metrics.total || 0) + ' 条'),
        ]),
        h('div', { key: 'duo', style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: T.space.lg } }, [
          h('div', { key: 'dist', style: Object.assign({}, card, { padding: T.space.lg }) }, [
            h('div', { key: 't', style: { fontWeight: 600, fontSize: T.font.sub, marginBottom: 8 } }, '状态分布'),
            statusRows.length ? h('div', { key: 'rows', style: { display: 'flex', flexDirection: 'column', gap: 6 } }, statusRows) : h(Empty, { key: 'e', text: '还没有需求进入这个迭代。' }),
          ]),
          h('div', { key: 'ms', style: Object.assign({}, card, { padding: T.space.lg }) }, [
            h('div', { key: 't', style: Object.assign({}, rowCss, { justifyContent: 'space-between', marginBottom: 8 }) }, [
              h('span', { key: 'a', style: { fontWeight: 600, fontSize: T.font.sub } }, '里程碑'),
              h('span', { key: 'b', style: muted }, overdueMilestones ? '逾期 ' + overdueMilestones + ' 项' : '无逾期'),
            ]),
            milestoneRows.length ? h('div', { key: 'rows' }, milestoneRows) : h(Empty, { key: 'e', text: '还没有设置里程碑。' }),
          ]),
        ]),
        h('div', { key: 'risk', style: Object.assign({}, card, { padding: T.space.lg, display: 'flex', flexDirection: 'column', gap: 8 }) }, [
          h('div', { key: 't', style: Object.assign({}, rowCss, { justifyContent: 'space-between' }) }, [
            h('span', { key: 'a', style: { fontWeight: 600, fontSize: T.font.sub } }, '风险与阻塞'),
            h('div', { key: 'b', style: rowCss }, [
              h(Chip, { key: 'm', tone: overdueMilestones ? C.err : C.ok }, '里程碑逾期 ' + overdueMilestones),
              h(Chip, { key: 'h', tone: highBlockers ? C.warn : C.ok }, '高风险阻塞 ' + highBlockers),
            ]),
          ]),
          blockerItems.length
            ? blockerItems.map((item, index) => h('div', {
                key: index,
                style: Object.assign({}, rowCss, { gap: 8, padding: '6px 0', borderBottom: '1px solid ' + C.border }),
              }, [
                h(Chip, { key: 'l', tone: item.level === 'high' ? C.err : C.warn }, item.level === 'high' ? '高' : '中'),
                h('code', { key: 'c', style: { fontSize: T.font.meta, color: C.sub } }, item.code || '—'),
                h('span', { key: 't', style: { flex: 1, fontSize: T.font.small } }, item.title + (item.detail ? ' · ' + item.detail : '')),
                item.since ? h('span', { key: 's', style: muted }, '自 ' + item.since) : null,
                item.requirementId && onDetail ? h(Btn, { key: 'x', small: true, onClick: () => onDetail(item.requirementId) }, '处理') : null,
              ]))
            : h(Empty, { key: 'e', text: '当前没有逾期的里程碑或停滞需求。' }),
        ]),
        h('div', { key: 'reqs', style: Object.assign({}, card, { padding: T.space.lg, display: 'flex', flexDirection: 'column', gap: 8 }) }, [
          h('div', { key: 't', style: Object.assign({}, rowCss, { justifyContent: 'space-between' }) }, [
            h('span', { key: 'a', style: { fontWeight: 600, fontSize: T.font.sub } }, '迭代需求（' + rows.length + '）'),
            h('span', { key: 'b', style: muted }, '已选 ' + selectedIds.length + ' 条'),
          ]),
          rows.length
            ? h('div', { key: 'table', style: { overflowX: 'auto' } }, h('table', { style: { width: '100%', borderCollapse: 'collapse' } }, [
                h('thead', { key: 'h' }, h('tr', null, [
                  h('th', { key: 'ck', style: Object.assign({}, th, { width: 32 }) }, h('input', { type: 'checkbox', checked: allSelected, onChange: toggleAll })),
                  ...['编号', '需求', '状态', '优先级', '产品经理', '负责人', '里程碑', '覆盖', '操作'].map((text) => h('th', { key: text, style: th }, text)),
                ])),
                h('tbody', { key: 'b' }, requirementRows),
              ]))
            : h(Empty, { key: 'e', text: '还没有需求进入这个迭代，点右上角「规划」关联需求。' }),
        ]),
        h('div', { key: 'spec', style: Object.assign({}, card, { padding: T.space.lg, display: 'flex', flexDirection: 'column', gap: 8 }) }, [
          h('div', { key: 't', style: Object.assign({}, rowCss, { justifyContent: 'space-between' }) }, [
            h('span', { key: 'a', style: { fontWeight: 600, fontSize: T.font.sub } }, '迭代需求分析说明书'),
            h(Btn, { key: 'g', small: true, tone: 'primary', busy: busy === 'gen', onClick: generateSpec }, '生成说明书'),
          ]),
          h('div', { key: 'q', style: { fontSize: 12, color: iterationQualityReady ? C.ok : C.warn } },
            '质量与一致性：通过 ' + (iterationQuality ? iterationQuality.pass : 0) + ' / ' + rows.length
              + (iterationQualityReady ? '' : ' · 发布前需全部通过' + (iterationQualityGap ? '（' + iterationQualityGap + '）' : ''))),
          specList.length
            ? h('div', { key: 'table', style: { overflowX: 'auto' } }, h('table', { style: { width: '100%', borderCollapse: 'collapse' } }, [
                h('thead', { key: 'h' }, h('tr', null, ['版本', '状态', '范围', '时间', '预览与导出'].map((text) => h('th', { key: text, style: th }, text)))),
                h('tbody', { key: 'b' }, specRows),
              ]))
            : h(Empty, { key: 'e', text: '还没有生成迭代说明书；发布前必须有一份已发布且未过期的说明书。' }),
        ]),
        h('div', { key: 'basic', style: Object.assign({}, card, { padding: T.space.lg }) }, [
          h('div', { key: 't', style: Object.assign({}, rowCss, { justifyContent: 'space-between' }) }, [
            h('span', { key: 'a', style: { fontWeight: 600, fontSize: T.font.sub } }, '基本信息与角色'),
            h(Btn, { key: 'x', small: true, onClick: () => setShowBasic(!showBasic) }, showBasic ? '收起' : '展开'),
          ]),
          showBasic ? h('div', { key: 'body', style: { marginTop: 8 } }, it ? [
            locked ? h(Notice, { key: 'lock', text: '迭代已发布，基本信息只读。', tone: 'warn' }) : null,
            h(InlineField, { key: 'name', label: '迭代名称', value: it.name, disabled: locked, onSave: (v) => saveBasic('name', v) }),
            h(InlineField, { key: 'goal', label: '迭代目标', value: it.goal || '', multiline: true, disabled: locked, onSave: (v) => saveBasic('goal', v) }),
            h('div', { key: 'dates', style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: T.space.sm } }, [
              h(InlineField, { key: 'st', label: '开始日期', type: 'date', value: it.startDate || '', disabled: locked, onSave: (v) => saveBasic('startDate', v) }),
              h(InlineField, { key: 'en', label: '结束日期', type: 'date', value: it.endDate || '', disabled: locked, onSave: (v) => saveBasic('endDate', v) }),
            ]),
            h(InlineField, { key: 'cap', label: '容量（人日）', type: 'number', value: it.capacityDays == null ? '0' : it.capacityDays, disabled: locked, onSave: (v) => saveBasic('capacityDays', Number(v)) }),
            h(InlineField, { key: 'purpose', label: '迭代目的', value: meta.purpose, multiline: true, disabled: locked, onSave: (v) => saveMeta({ purpose: v }) }),
            h('div', { key: 'roles', style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: T.space.sm } }, [
              ['pm', '产品经理'], ['tech', '研发负责人'], ['test', '测试负责人'], ['implement', '实施负责人'],
            ].map(([key, text]) => h(InlineField, {
              key: 'r-' + key,
              label: text,
              value: (meta.roles && meta.roles[key]) || '',
              disabled: locked,
              onSave: (v) => saveMeta({ roles: Object.assign({}, meta.roles, { [key]: v }) }),
            }))),
          ] : [h(Spinner, { key: 's' })]) : null,
        ]),
        h('div', { key: 'analysis', style: Object.assign({}, card, { padding: T.space.lg }) }, [
          h('div', { key: 't', style: { fontWeight: 600, fontSize: T.font.sub, marginBottom: 8 } }, '迭代分析（确定性）'),
          stat
            ? h('div', { key: 'k', style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: T.space.sm } }, [
                ['需求总数', stat.totals ? stat.totals.requirements : 0],
                ['缺口分析', (stat.missingAnalysis || []).length],
                ['风险项', (stat.risks || []).length],
              ].map(([text, value]) => h('div', { key: text, style: Object.assign({}, card, { padding: 10 }) }, [
                h('div', { key: 'l', style: muted }, text),
                h('div', { key: 'v', style: { fontSize: 18, fontWeight: 600 } }, String(value)),
              ])).concat((stat.risks || []).length
                ? [h('div', { key: 'r', style: { fontSize: 12, color: C.warn, gridColumn: '1 / -1' } }, (stat.risks || []).map((risk) => risk.code).join(' · '))]
                : []))
            : h(Spinner, { key: 's' }),
        ]),
        batch === 'progress' ? h(Modal, {
          key: 'batch-progress',
          title: '批量维护进展',
          onClose: () => setBatch(''),
          footer: [
            h(Btn, { key: 'c', onClick: () => setBatch('') }, '取消'),
            h(Btn, { key: 'o', tone: 'primary', busy: busy === 'batch', onClick: () => submitProgress().catch((err) => setNotice({ text: err.message, tone: 'error' })) }, '写入进展'),
          ],
        }, [
          h('div', { key: 'n', style: Object.assign({}, muted, { marginBottom: 8 }) }, '已选 ' + selectedIds.length + ' 条需求，写入同一个里程碑完成日期。'),
          h('label', { key: 'field', style: { display: 'block', marginBottom: 8 } }, [
            h('span', { key: 'l', style: label }, '里程碑节点'),
            h('select', { key: 's', value: batchField, onChange: (event) => setBatchField(event.target.value), style: Object.assign({ width: '100%' }, inputCss) },
              [h('option', { key: '', value: '' }, '选择节点…')].concat([
                ['reviewedAt', '评审完成'], ['submittedAt', '开发完成'], ['testedAt', '测试完成'],
                ['uatAt', 'UAT 完成'], ['pilotAt', '试点完成'], ['releasedAt', '上线推广'],
              ].map(([value, text]) => h('option', { key: value, value }, text)))),
          ]),
          h('label', { key: 'date', style: { display: 'block', marginBottom: 8 } }, [
            h('span', { key: 'l', style: label }, '完成日期'),
            h('input', { key: 'i', type: 'date', value: batchDate, onChange: (event) => setBatchDate(event.target.value), style: Object.assign({ width: '100%' }, inputCss) }),
          ]),
          selectedIds.length
            ? h('div', { key: 'list', style: { display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 180, overflow: 'auto' } },
                selectedIds.map((id) => {
                  const item = rows.find((row) => row.id === id) || {}
                  return h('div', { key: id, style: muted }, (item.code || id) + ' · ' + (item.title || ''))
                }))
            : h(Notice, { key: 'empty', text: '先在下方需求表里勾选需求。', tone: 'warn' }),
        ]) : null,
        batch === 'status' ? h(Modal, {
          key: 'batch-status',
          title: '批量更新状态',
          onClose: () => setBatch(''),
          footer: [
            h(Btn, { key: 'c', onClick: () => setBatch('') }, '取消'),
            h(Btn, { key: 'o', tone: 'primary', busy: busy === 'adv', onClick: () => submitStatus().catch((err) => setNotice({ text: err.message, tone: 'error' })) }, '统一更新'),
          ],
        }, [
          h(Notice, { key: 'hint', text: '状态流转作用于迭代内全部需求，逐条校验前置条件，不合法的会单独返回。', tone: 'info' }),
          h('select', { key: 'to', value: advanceTo, onChange: (event) => setAdvanceTo(event.target.value), style: Object.assign({ width: '100%' }, inputCss) },
            [h('option', { key: '', value: '' }, '选择目标状态…')].concat(STATUS_NAMES.map((name) => h('option', { key: name, value: name }, name)))),
        ]) : null,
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
        { label: '生成业务流程图', text: '请使用 archify 技能，基于最新分析版本生成业务流程图，再以 generate_flowchart 提案提交（diagramType=business）。' },
        { label: '生成系统架构图', text: '请使用 archify 技能生成系统架构图，再以 generate_flowchart 提案提交（diagramType=architecture）。' },
        { label: '生成功能流程图', text: '请使用 archify 技能生成功能流程图，再以 generate_flowchart 提案提交（diagramType=function）；archify 不可用时可退回内置渲染器。' },
        { label: '生成数据流程图', text: '请使用 archify 技能生成数据流程图，再以 generate_flowchart 提案提交（diagramType=dataflow）。' },
        { label: '生成时序图', text: '请使用 archify 技能生成时序图，再以 generate_flowchart 提案提交（diagramType=sequence）。' },
        { label: '生成原型', text: '请使用 prd-prototype 技能，按功能清单生成界面原型（每页覆盖默认/空/加载/错误/无权限五态），并以 generate_prototype 提案提交。' },
      ],
      review: [
        { label: '质量预检', text: '请使用 prd-quality 技能，按完整性/一致性/可验收性/安全性检查当前产物，列出阻断项。' },
        { label: '发起评审', text: '请汇总当前分析版本与说明书版本，准备 start_review 提案，评审人不少于 2 人。' },
      ],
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
      const [opening, setOpening] = useState(false)
      const load = () => {
        api('/requirements/' + requirementId + '/session')
          .then((body) => setBinding(body))
          .catch((err) => setError(err.message))
      }
      useEffect(() => { load() }, [requirementId])
      useEffect(() => {
        const onChange = () => load()
        window.addEventListener('pmdesk:binding-changed', onChange)
        return () => window.removeEventListener('pmdesk:binding-changed', onChange)
      }, [requirementId])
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
          // The server is the source of truth for the binding; refresh even
          // when the change was refused.
          load()
        }
      }
      async function openInChat() {
        if (!binding || !binding.sessionId || opening) return
        setOpening(true)
        setError('')
        const result = await openHostSession(binding.sessionId)
        if (!result.ok) setError(result.reason)
        setOpening(false)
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
          bound && binding.cwd
            ? h('span', {
                key: 'cwd', title: '会话工作区：' + binding.cwd,
                style: { fontSize: 11, color: C.sub, maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
              }, '工作区 ' + binding.cwd)
            : null,
          bound && binding.mode ? h(Chip, { key: 'm', tone: 'idle' }, binding.mode === 'existing' ? '已有会话' : '新建会话') : null,
          h('span', { key: 'sp', style: { flex: 1 } }),
          bound
            ? h(Btn, { key: 'open', small: true, busy: opening, onClick: openInChat }, '在对话中打开')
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
      const [binding, setBinding] = useState(null)
      const [modelCatalog, setModelCatalog] = useState({ providers: [], default: null })
      const [modelBusy, setModelBusy] = useState(false)
      const [permission, setPermission] = useState({ presets: [], current: '', supported: false })
      const [permissionBusy, setPermissionBusy] = useState(false)
      const listRef = useRef(null)

      const loadPermission = useCallback(() => {
        api('/session/permission?requirementId=' + encodeURIComponent(requirementId))
          .then((body) => setPermission({
            presets: body.presets || [],
            current: body.current || body.defaultPreset || '',
            supported: Boolean(body.supported),
          }))
          .catch(() => {
            /* an older host simply has no permission service */
          })
      }, [requirementId])

      async function pickPermission(value) {
        const preset = permission.presets.find((item) => item.id === value)
        if (!preset || value === permission.current) return
        const risky = Boolean(preset.confirm) || preset.risk === 'high'
        if (risky && typeof window !== 'undefined' && typeof window.confirm === 'function') {
          if (!window.confirm('切换到「' + preset.label + '」？' + (preset.description || '') + '\n仅在可信会话中启用。')) return
        }
        setPermissionBusy(true)
        setError('')
        try {
          const body = await api('/session/permission', {
            method: 'POST',
            body: { requirementId, preset: value, ackRisk: risky },
          })
          setPermission((prev) => ({ ...prev, current: body.current || (body.unchanged ? prev.current : value) }))
        } catch (err) {
          const extra = err.detail || err.details
          setError(err.message + (extra && String(extra) !== err.message ? '（' + extra + '）' : ''))
          loadPermission()
        } finally {
          setPermissionBusy(false)
        }
      }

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
          .finally(() => {
            // Opening binds the session; the bar must not keep a stale state.
            window.dispatchEvent(new Event('pmdesk:binding-changed'))
          })
        return () => {
          alive = false
        }
      }, [requirementId])

      const loadBinding = useCallback(() => {
        api('/requirements/' + requirementId + '/session')
          .then((body) => setBinding(body))
          .catch(() => {})
      }, [requirementId])

      useEffect(() => {
        loadBinding()
        api('/session/models')
          .then((body) => setModelCatalog(body || { providers: [], default: null }))
          .catch(() => setModelCatalog({ providers: [], default: null }))
      }, [loadBinding])

      useEffect(() => {
        loadPermission()
      }, [loadPermission])

      async function pickModel(value) {
        const split = String(value).split('::')
        if (split.length !== 2 || !split[0] || !split[1]) return
        setModelBusy(true)
        setError('')
        try {
          await api('/requirements/' + requirementId + '/session/model', {
            method: 'POST',
            body: { provider: split[0], model: split[1] },
          })
          loadBinding()
        } catch (err) {
          setError(err.message)
        } finally {
          setModelBusy(false)
        }
      }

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
      const selectStyle = {
        height: 24,
        maxWidth: 170,
        fontSize: 11,
        padding: '0 4px',
        border: '1px solid ' + C.border2,
        borderRadius: T.radius.control,
        background: C.layer1,
        color: C.text,
      }
      const modelOptions = []
      for (const provider of (modelCatalog && modelCatalog.providers) || []) {
        for (const model of provider.models || []) {
          modelOptions.push({ value: provider.provider + '::' + model.id, label: provider.name + ' · ' + model.name })
        }
      }
      const override = binding && binding.modelOverride ? binding.modelOverride : null
      const activeModel = override && override.provider && override.model
        ? override.provider + '::' + override.model
        : modelCatalog && modelCatalog.default && modelCatalog.default.provider
          ? modelCatalog.default.provider + '::' + modelCatalog.default.model
          : ''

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
          session && session.cwd
            ? h('span', {
                key: 'cwd',
                title: session.cwd,
                style: { fontSize: 10, color: C.sub, maxWidth: 150, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
              }, String(session.cwd).split(/[\\/]/).filter(Boolean).slice(-2).join('/'))
            : null,
          h('span', { key: 'u', style: { marginLeft: 'auto', fontSize: 11, color: C.sub } },
            usage ? '输入 ' + usage.inputTokens + ' / 输出 ' + usage.outputTokens : ''),
        ]),
        h(BindingBar, { key: 'bind', requirementId, stage, onBound: () => reload(true) }),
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
          prompts.length
            ? h('div', { key: 'prompts', style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
                prompts.map((item) => h(Btn, { key: item.label, small: true, disabled: busy || !session, onClick: () => send(item.text) }, item.label)))
            : null,
          h('div', {
            key: 'box',
            style: { border: '1px solid ' + C.border2, borderRadius: 10, background: C.bg, display: 'flex', flexDirection: 'column', overflow: 'hidden' },
          }, [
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
                border: 'none',
                outline: 'none',
                background: 'transparent',
                color: C.text,
                boxSizing: 'border-box',
                fontFamily: 'inherit',
              },
            }),
            h('div', { key: 'bar', style: { display: 'flex', alignItems: 'center', gap: 6, padding: '6px 8px', borderTop: '1px solid ' + C.border, flexWrap: 'wrap' } }, [
              permission.presets.length
                ? h('select', {
                    key: 'permission',
                    title: permission.supported
                      ? '本会话权限：' + ((permission.presets.find((item) => item.id === permission.current) || {}).description || '')
                      : '当前宿主未提供权限切换能力，本会话沿用宿主默认权限',
                    value: permission.current || (permission.presets[0] && permission.presets[0].id) || '',
                    disabled: !permission.supported || permissionBusy || busy,
                    onChange: (event) => pickPermission(event.target.value),
                    style: Object.assign({}, selectStyle, {
                      maxWidth: 140,
                      color: permission.current === 'danger-full-access' ? C.err : C.text,
                      borderColor: permission.current === 'danger-full-access' ? C.err : C.border2,
                      opacity: permission.supported ? 1 : 0.6,
                    }),
                  }, (permission.presets.some((item) => item.id === permission.current)
                    ? permission.presets
                    : [{ id: permission.current || 'custom', label: '自定义', description: '当前 sandbox 与审批组合不属于任何预设' }].concat(permission.presets))
                    .map((item) => h('option', { key: item.id, value: item.id }, item.label)))
                : null,
              h('select', {
                key: 'model',
                title: '本环节使用的模型',
                value: activeModel,
                disabled: modelBusy,
                onChange: (event) => pickModel(event.target.value),
                style: selectStyle,
              }, (modelOptions.length ? modelOptions : [{ value: '', label: '默认模型' }])
                .concat(modelOptions.length && !modelOptions.some((item) => item.value === activeModel) && activeModel
                  ? [{ value: activeModel, label: activeModel.split('::').join(' · ') }]
                  : [])
                .map((item) => h('option', { key: item.value || 'none', value: item.value }, item.label))),
              h('span', { key: 'sp', style: { flex: 1 } }),
              h('span', { key: 'hint', style: { fontSize: 11, color: C.sub } }, 'Enter 发送 · Shift+Enter 换行'),
              h(Btn, { key: 'send', small: true, busy, disabled: !session || !draft.trim() || busy, onClick: () => send() }, '发送'),
            ]),
          ]),
        ]),
      ])
    }

    function RequirementWorkspace({ requirementId, onBack, onDossier }) {
      const detail = useApi(requirementId ? '/requirements/' + requirementId : '')
      const projectId = detail.data && detail.data.project ? detail.data.project.id : ''
      const [notice, setNotice] = useState(null)
      const [busy, setBusy] = useState('')
      const [artifactsBusy, setArtifactsBusy] = useState('')
      const [stage, setStage] = useState('')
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
        detail.reload()
      }, [requirementId])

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

      const draftProposal = data && data.proposals
        ? data.proposals.find((item) => item.status === 'pending'
            && (item.action === 'generate_analysis' || item.action === 'update_analysis')
            && item.payload && item.payload.analysis) || null
        : null
      const artifactDrafts = data && data.proposals
        ? data.proposals.filter((item) => item.status === 'pending'
            && ['generate_flowchart', 'generate_prototype', 'revise_prototype', 'generate_spec'].includes(item.action))
        : []

      async function decideDraft(id, kind) {
        setBusy('draft-' + id)
        setNotice(null)
        try {
          await api('/proposals/' + id + '/' + kind, { method: 'POST', body: {} })
          setNotice({ text: kind === 'apply' ? '草稿已写入，生成新版本' : '已放弃草稿，未产生数据', tone: 'ok' })
          detail.reload()
        } catch (error) {
          setNotice({ text: error.message, tone: 'error' })
        } finally {
          setBusy('')
        }
      }

      function openFullPreview(kind, payload) {
        openPreview(previewPathOf(kind, payload || {}))
      }


      const DRAFT_LABELS = {
        generate_flowchart: '流程图草稿', generate_prototype: '原型草稿',
        revise_prototype: '原型改稿草稿', generate_spec: '说明书草稿',
      }
      const DIAGRAM_NAMES = {
        business: '业务流程图', architecture: '系统架构图', function: '功能流程图',
        dataflow: '数据流程图', sequence: '时序图',
      }
      const MEMORY_LABELS = { profile: '项目画像', baseline: '产品基线', 'design-spec': '设计规范' }
      function draftMeta(proposal, currentVersion) {
        const base = proposal && proposal.payload ? proposal.payload.baseVersion : undefined
        if (typeof base !== 'number') return '未写入 · 待确认'
        if (typeof currentVersion === 'number' && currentVersion !== base) return '未写入 · 基于旧版本 V' + base
        return '未写入 · 基于 V' + base
      }
      const latestPrototypeVersion = prototypes.length ? prototypes[0].version : 0
      const latestSpecVersion = data && data.specs && data.specs.length ? data.specs[0].version : 0
      function artifactDraftCard(proposal, hasVersion, currentVersion) {
        const pl = proposal.payload || {}
        const line = { fontSize: 12, color: C.sub, lineHeight: 1.7 }
        let body = null
        if (proposal.action === 'generate_flowchart') {
          const steps = pl.steps || pl.nodes || pl.messages || []
          const names = steps.map((step) => (typeof step === 'string' ? step : step.name || step.text || '')).filter(Boolean)
          body = h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4 } }, [
            h('div', { key: 't', style: { fontSize: 13, fontWeight: 500 } }, pl.title || '未命名流程图'),
            h('div', { key: 'm', style: line }, (DIAGRAM_NAMES[pl.diagramType] || '功能流程图') + ' · ' + names.length + ' 个步骤'),
            names.length ? h('div', { key: 's', style: line }, names.slice(0, 12).join(' → ') + (names.length > 12 ? ' …' : '')) : null,
          ])
        } else if (proposal.action === 'generate_prototype' || proposal.action === 'revise_prototype') {
          const pages = Array.isArray(pl.pages) ? pl.pages : []
          body = h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4 } }, [
            h('div', { key: 'm', style: line }, pages.length ? pages.length + ' 个页面' : '按改稿说明更新现有原型'),
            pages.length
              ? h('div', { key: 's', style: line }, pages.map((page) => page.name || '未命名页面').join('、'))
              : h('div', { key: 'i', style: line }, pl.instruction || '未填写改稿说明'),
          ])
        } else {
          body = h('div', { style: line }, '确认后按最新分析版本与已确认原型生成说明书正文，正文写入后再发布。')
        }
        return h(CardBlock, {
          key: 'draft-' + proposal.id,
          title: DRAFT_LABELS[proposal.action] || '草稿',
          meta: draftMeta(proposal, currentVersion),
        }, [
          h('div', { key: 'n', style: { fontSize: 11, color: C.warn, marginBottom: 6, lineHeight: 1.6 } },
            proposal.summary || '会话按技能产出，确认后写入新版本；放弃不产生数据。'),
          body,
          h('div', { key: 'a', style: { display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 8 } }, [
            h(Btn, {
              key: 'd', small: true, busy: busy === 'draft-' + proposal.id,
              onClick: () => decideDraft(proposal.id, 'discard'),
            }, '放弃'),
            h(Btn, {
              key: 'c', small: true, tone: 'primary', busy: busy === 'draft-' + proposal.id,
              onClick: () => decideDraft(proposal.id, 'apply'),
            }, hasVersion ? '确认更新' : '确认写入'),
          ]),
        ])
      }

      function analysisCards(value) {
        const latestAnalysis = value
        const designs = Array.isArray(latestAnalysis.applicationDesigns) ? latestAnalysis.applicationDesigns : []
        const systems = Array.isArray(latestAnalysis.integrationSystems) ? latestAnalysis.integrationSystems : []
        const functions = Array.isArray(latestAnalysis.functions) ? latestAnalysis.functions : []
        const rules = Array.isArray(latestAnalysis.rules) ? latestAnalysis.rules : []
        const support = Array.isArray(latestAnalysis.supportFunctions) ? latestAnalysis.supportFunctions : []
        const involved = (requirement.involved_apps || []).map((item) => item.name).filter(Boolean)
        const labels = (items, key) => (items || []).map((item) => (typeof item === 'string' ? item : item[key] || item.name || '')).filter(Boolean)
        const emptyLine = (text) => h('div', { style: { fontSize: 12, color: C.sub } }, text)

        const cards = []
        if (latestAnalysis.description) {
          cards.push(h(CardBlock, { key: 'desc', title: '需求描述' }, [
            h('div', { key: 'd', style: { whiteSpace: 'pre-wrap', fontSize: T.font.body, lineHeight: 1.6 } }, latestAnalysis.description),
          ]))
        }
        const designBodies = designs.length
          ? designs.map((design, index) => renderAnalysisDesign(design, index + '-'))
          : [renderAnalysisDesign({ functions, rules, supportFunctions: support }, 'flat-')]
        if (designs.length && (rules.length || support.length)) {
          designBodies.push(h('div', { key: 'public', style: { marginTop: 8 } }, [
            h('div', { key: 'h', style: { fontSize: 12, fontWeight: 600, color: C.text } }, '公共规则与支撑'),
            h('div', { key: 'rl', style: analysisSubLabel() }, '业务规则说明'),
            analysisList(rules, (rule, index) => h('li', { key: index }, analysisItemName(rule)), '暂无公共规则'),
            h('div', { key: 'sl', style: analysisSubLabel() }, '支撑功能说明'),
            analysisList(support, (item, index) => h('li', { key: index }, analysisItemName(item)), '暂无公共支撑'),
          ]))
        }
        cards.push(h(CardBlock, {
          key: 'fn',
          title: '功能设计',
          meta: designs.length
            ? designs.length + ' 个应用 · ' + designs.reduce((sum, item) => sum + ((item && item.functions) || []).length, 0) + ' 项功能'
            : functions.length ? functions.length + ' 项功能' : '',
        }, designBodies))
        cards.push(h(CardBlock, {
          key: 'int',
          title: '集成说明',
          meta: systems.length ? systems.length + ' 个系统' : '',
        }, [renderAnalysisIntegration(latestAnalysis)]))
        const plans = Array.isArray(latestAnalysis.diagramPlan) ? latestAnalysis.diagramPlan : []
        if (plans.length) {
          cards.push(h(CardBlock, { key: 'plan', title: '图计划', meta: plans.length + ' 张图' },
            plans.map((plan, index) => h('div', {
              key: index,
              style: { marginBottom: index === plans.length - 1 ? 0 : 8, fontSize: 12, lineHeight: 1.6 },
            }, [
              h('div', { key: 't' }, [
                h('strong', { key: 'n' }, plan.title || '未命名图表'),
                h('span', { key: 'y', style: { color: C.sub } }, ' · ' + (DIAGRAM_NAMES[plan.type] || plan.type || '未定类型')),
              ]),
              plan.scenario ? h('div', { key: 's', style: { color: C.sub } }, plan.scenario) : null,
              (plan.refs || []).length
                ? h('div', { key: 'r', style: { color: C.sub } }, '依据：' + plan.refs.join('、'))
                : null,
            ]))))
        }
        const acceptance = Array.isArray(latestAnalysis.acceptance)
          ? labels(latestAnalysis.acceptance, 'text')
          : latestAnalysis.acceptance
            ? [String(latestAnalysis.acceptance)]
            : []
        cards.push(h(CardBlock, { key: 'rel', title: '关联应用与验收' }, [
          h('div', { key: 'apps', style: { display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: acceptance.length ? 8 : 0 } },
            (designs.length ? designs.map((design) => design.name) : involved).filter(Boolean).map((name, index) =>
              h(Chip, { key: index, tone: C.brand }, name))),
          acceptance.length
            ? h('ul', { key: 'a', style: { margin: 0, paddingLeft: 18, fontSize: 12, lineHeight: 1.6 } },
                acceptance.map((item, index) => h('li', { key: index }, item)))
            : emptyLine('暂无验收口径'),
          (latestAnalysis.flows || []).length
            ? h('div', { key: 'f', style: { marginTop: 8, fontSize: 12, color: C.sub, lineHeight: 1.6 } },
                '业务流程：' + latestAnalysis.flows.map((step) => (typeof step === 'string' ? step : step.name || '')).filter(Boolean).join(' → '))
            : null,
          (Array.isArray(latestAnalysis.memoryRefs) ? latestAnalysis.memoryRefs : []).length
            ? h('div', { key: 'm', style: { marginTop: 8, fontSize: 12, color: C.sub, lineHeight: 1.6 } },
                '引用项目记忆：' + latestAnalysis.memoryRefs.map((ref) =>
                  (MEMORY_LABELS[ref.kind] || ref.kind || '') + (ref.version ? ' V' + ref.version : '')).filter(Boolean).join('、'))
            : null,
        ]))
        return h('div', { key: 'analysis', style: { display: 'flex', flexDirection: 'column' } }, cards)
      }

      function analysisStage() {
        const cards = []
        if (draftProposal) {
          cards.push(h(CardBlock, {
            key: 'draft',
            title: '分析草稿',
            meta: draftMeta(draftProposal, data.versions && data.versions.length ? data.versions[0].version : 0),
          }, [
            h('div', { key: 'n', style: { fontSize: 11, color: C.warn, marginBottom: 6, lineHeight: 1.6 } },
              draftProposal.summary || '会话按技能产出，确认后写入为新的分析版本；放弃不产生数据。'),
            draftProposal.payload.analysis.description || draftProposal.payload.analysis.functions
              ? analysisCards(draftProposal.payload.analysis)
              : h(Empty, { text: '草稿正文为空，建议回会话补充后再确认。' }),
            h('div', { key: 'a', style: { display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 8 } }, [
              h(Btn, {
                key: 'd', small: true, busy: busy === 'draft-' + draftProposal.id,
                onClick: () => decideDraft(draftProposal.id, 'discard'),
              }, '放弃'),
              h(Btn, {
                key: 'c', small: true, tone: 'primary', busy: busy === 'draft-' + draftProposal.id,
                onClick: () => decideDraft(draftProposal.id, 'apply'),
              }, latestAnalysis ? '确认更新' : '确认写入'),
            ]),
          ]))
        }
        if (!latestAnalysis) {
          if (!cards.length) {
            cards.push(h(CardBlock, { key: 'empty', title: '需求分析', meta: '未生成' }, [
              h(Empty, { text: '还没有分析版本。在左侧对话里说“生成分析初稿”，技能产出后以草稿形式出现在这里，确认后落库。' }),
            ]))
          }
          return h('div', { key: 'analysis', style: { display: 'flex', flexDirection: 'column', minWidth: 0 } }, cards)
        }
        cards.push(h(CardBlock, {
          key: 'version',
          title: '当前版本',
          meta: 'V' + data.versions[0].version + (draftProposal ? ' · 草稿在上方' : ''),
        }, [analysisCards(latestAnalysis)]))
        return h('div', { key: 'analysis', style: { display: 'flex', flexDirection: 'column', minWidth: 0 } }, cards)
      }

      function designStage() {
        const DIAGRAM_LABELS = {
          business: '业务流程图', architecture: '系统架构图', function: '功能流程图',
          dataflow: '数据流程图', sequence: '时序图',
        }
        const latest = prototypes.length ? prototypes[0] : null
        const pages = latest ? latest.pages || [] : []
        const trace = latest && latest.skillTrace && latest.skillTrace.length ? latest.skillTrace[0] : null
        const cardGrid = { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: 8 }
        const artifactCard = (item) => h('div', {
          key: item.key,
          style: {
            border: '1px solid ' + C.border, borderRadius: T.radius.box, background: C.layer2,
            display: 'flex', flexDirection: 'column', minWidth: 0, overflow: 'hidden',
          },
        }, [
          h('div', {
            key: 'thumb',
            style: { height: 96, background: C.bg, borderBottom: '1px solid ' + C.border, overflow: 'hidden' },
          }, h(Thumb, { url: item.thumbnailUrl, title: item.title })),
          h('div', { key: 'body', style: { padding: 10, display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 } }, [
            h('strong', {
              key: 't',
              title: item.title,
              style: { fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
            }, item.title),
            h('div', { key: 'm', style: { fontSize: 11, color: C.sub, lineHeight: 1.5 } }, item.meta || ''),
            h('div', { key: 'a', style: { display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 2 } }, item.actions),
          ]),
        ])
        const flowItems = flowcharts.map((item) => artifactCard({
          key: 'fc-' + item.id,
          title: item.title || ('分析版本 V' + item.analysisVersion + ' 流程图'),
          meta: (DIAGRAM_LABELS[item.diagramType] || '功能流程图') + ' · '
            + (item.skill ? item.skill + (item.skillVersion ? ' v' + item.skillVersion : '') : item.renderer)
            + ' · V' + item.analysisVersion,
          thumbnailUrl: item.thumbnailUrl,
          actions: [
            h(Btn, {
              key: 'f', small: true, tone: 'primary',
              onClick: () => openFullPreview('flowchart', { id: item.id, annotated: true }),
            }, '预览'),
            h(Btn, {
              key: 'o', small: true,
              onClick: () => openFullPreview('flowchart', { id: item.id }),
              title: '打开原始页面（不带标注）',
            }, '原版'),
          ],
        }))
        const specCount = latest && latest.designSpec && Array.isArray(latest.designSpec.applications)
          ? latest.designSpec.applications.length : 0
        const pageItems = latest ? pages.map((page) => artifactCard({
          key: 'pt-' + latest.id + '-' + page.index,
          title: page.name || ('第 ' + (page.index + 1) + ' 页'),
          meta: [page.module, 'V' + latest.version + ' · ' + latest.status,
            specCount ? '设计规范 · ' + specCount + ' 个应用' : '无设计规范',
            latest.skillTrace && latest.skillTrace.length ? latest.skillTrace[0].slug + ' v' + latest.skillTrace[0].version : '']
            .filter(Boolean).join(' · '),
          thumbnailUrl: page.thumbnailUrl,
          actions: [
            h(Btn, {
              key: 'f', small: true, tone: 'primary',
              onClick: () => openFullPreview('prototype', { id: latest.id, page: page.index, annotated: true }),
            }, '预览'),
            h(Btn, {
              key: 'o', small: true,
              onClick: () => openFullPreview('prototype', { id: latest.id, page: page.index }),
              title: '打开原始页面（不带标注）',
            }, '原版'),
          ],
        })) : []
        return h('div', { key: 'design', style: { display: 'flex', flexDirection: 'column' } }, [
          ...artifactDrafts.map((proposal) => artifactDraftCard(proposal,
            proposal.action === 'generate_flowchart' ? flowcharts.length > 0
              : proposal.action === 'generate_prototype' || proposal.action === 'revise_prototype' ? Boolean(latest)
                : Boolean(data && data.specs && data.specs.length),
            proposal.action === 'generate_prototype' || proposal.action === 'revise_prototype' ? latestPrototypeVersion
              : proposal.action === 'generate_spec' ? latestSpecVersion : undefined)),
          h(CardBlock, { key: 'flow', title: '流程图', meta: flowcharts.length ? flowcharts.length + ' 张' : '' }, [
            flowcharts.length
              ? h('div', { key: 'g', style: cardGrid }, flowItems)
              : h(Empty, { key: 'e', text: '还没有流程图。在左侧会话说“生成流程图”，由 archify 技能产出后出现在这里。' }),
          ]),
          h(CardBlock, {
            key: 'pages',
            title: '界面原型',
            meta: latest ? 'V' + latest.version + ' · ' + latest.status + ' · ' + pages.length + ' 页' + (trace ? ' · ' + trace.slug + ' v' + trace.version : '') : '未生成',
          }, latest && pages.length
            ? h('div', { key: 'g', style: cardGrid }, pageItems)
            : h(Empty, { key: 'e', text: '还没有原型页面。在左侧说“生成原型”，确认后按页面卡片出现在这里。' }),
          ),
        ])
      }

      function reviewStage() {
        return h('div', { key: 'review', style: { display: 'flex', flexDirection: 'column', minWidth: 0 } }, [
          h(CardBlock, { key: 'sg', title: '评审问题', meta: suggestions.length ? suggestions.length + ' 条' : '暂无' }, [
            suggestions.length
              ? h('div', { key: 'l', style: { display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0 } },
                  suggestions.map((item) => h('div', {
                    key: item.id,
                    style: {
                      border: '1px solid ' + C.border,
                      borderRadius: T.radius.box,
                      padding: 10,
                      background: C.layer2,
                      minWidth: 0,
                    },
                  }, [
                    h('div', { key: 'h', style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } }, [
                      h('strong', { key: 't', style: { fontSize: 12, minWidth: 0 } }, item.title),
                      h(Chip, { key: 's', tone: item.status === '已消除' ? C.ok : C.warn }, item.status),
                    ]),
                    item.detail ? h('div', { key: 'd', style: { fontSize: 12, color: C.sub, marginTop: 4, lineHeight: 1.6 } }, item.detail) : null,
                    h('div', { key: 'i', style: { fontSize: 11, color: C.sub, marginTop: 6, lineHeight: 1.6 } },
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
                            h('code', { key: 'code', style: { fontSize: 12, color: C.sub } }, requirement.code || '未编号'),
                            h(Chip, { key: 'status', tone: statusTone(requirement.status) }, requirement.status),
                            requirement.stall_since ? h(Chip, { key: 'stall', tone: C.warn }, '停滞') : null,
                            h('strong', {
                              key: 'title',
                              style: { fontSize: 15, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
                            }, requirement.title),
                            h('span', { key: 'sp', style: { flex: 1 } }),
                            onDossier ? h(Btn, { key: 'dossier', small: true, onClick: onDossier }, '需求详情') : null,
                            h(Btn, { key: 'refresh', small: true, onClick: refreshAll }, '刷新 ⟳'),
                          ]),
                          h('div', { key: 'r2', style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' } }, [
                            h(SegmentedTabs, {
                              items: WORK_STAGES,
                              value: stageKey,
                              onChange: (next) => {
                                setStage(next)
                              },
                            }),
                            h('span', { key: 'sp', style: { flex: 1 } }),
                            h('span', {
                              key: 'tokens',
                              title: cost ? '输入 ' + cost.inputTokens + ' / 输出 ' + cost.outputTokens + ' tokens' : '',
                              style: { fontSize: 11, color: C.sub },
                            }, cost ? '共 ' + (cost.tokens || 0) + ' tokens' : '共 — tokens'),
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
                          h('main', { key: 'out', style: { flex: 1, minWidth: 0, overflowY: 'auto', overflowX: 'hidden', padding: 16, display: 'flex', flexDirection: 'column', gap: T.space.md } }, [
                            doc
                              ? h(Modal, {
                                  key: 'doc',
                                  title: '编辑产物文件',
                                  wide: true,
                                  onClose: () => setDoc(null),
                                }, h(DocPanel, {
                                  outputId: doc.id,
                                  sessionId: (data && data.sessionId) || '',
                                  onClose: () => setDoc(null),
                                  onError: (message) => setNotice({ text: message, tone: 'error' }),
                                  onSaved: () => {
                                    detail.reload()
                                    setNotice({ text: '产物文件已保存', tone: 'ok' })
                                  },
                                }))
                              : null,
                        stageKey !== 'clarify' ? stageBody : null,
                        h('div', { key: 'clarify-only', style: { display: stageKey === 'clarify' ? 'block' : 'none', minWidth: 0 } }, [
                        h(CardBlock, { key: 'gaps', title: '澄清缺口', meta: gapLabels.length ? gapLabels.length + ' 项待补' : '已齐全' }, [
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
                        h(CardBlock, { key: 'clarify', title: '澄清信息', meta: '会话确认后写入' }, [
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
                        h(CardBlock, { key: 'status', title: '状态推进', meta: requirement.status || '' }, [
                          h('div', { key: 'rows', style: { display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 } },
                            transitions.length
                              ? transitions.map((transition) =>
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
                            )
                              : h(Empty, { key: 'e', text: '当前状态没有可推进的下一步。' }),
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
                        h(CardBlock, { key: 'stage-progress', title: '产物与进展' }, [
                          h(StageProgress, { key: 'sp', detail: data }),
                        ]),
                        h(CardBlock, {
                          key: 'outputs',
                          title: '产物文件',
                          meta: '新标签页预览',
                        }, [
                          h(OutputsCard, {
                            key: 'out',
                            detail: data,
                            onOpen: (item) => setDoc({ id: item.id, label: item.label }),
                            onError: (message) => setNotice({ text: message, tone: 'error' }),
                          }),
                        ]),
                        h(CardBlock, { key: 'artifacts', title: '操作', meta: '优先级 / 说明书 / 评审 / 变更' }, [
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
                        h(CardBlock, {
                          key: 'proposals',
                          title: '提案',
                          meta: (data.proposals || []).length ? (data.proposals || []).length + ' 条' : '暂无',
                        }, [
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
                        h(CardBlock, {
                          key: 'events',
                          title: '事件时间线',
                          meta: '只追加 · ' + (data.events || []).length + ' 条',
                        }, [
                          h('div', { key: 'list', style: { display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 } },
                            (data.events || []).length
                              ? (data.events || []).map((event) =>
                                  h('div', { key: event.id, style: { fontSize: 12, display: 'flex', gap: 8, flexWrap: 'wrap', minWidth: 0 } }, [
                                    h('span', { key: 't', style: { color: C.sub, minWidth: 130 } }, fmt(event.at)),
                                    h(Chip, { key: 'ty', tone: C.idle }, event.type),
                                    h('span', { key: 'm', style: { flex: 1, minWidth: 120 } }, event.message || ''),
                                  ]),
                                )
                              : h(Empty, { key: 'e', text: '还没有事件。澄清、分析、评审等动作会记录在这里。' }),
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
          const opened = await openHostSession(body.sessionId)
          setNotice(opened.ok
            ? { text: '已打开需求会话；在会话顶部切到 “Pmdesk” 视图继续。', tone: 'ok' }
            : { text: opened.reason, tone: 'error' })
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
    // The create wizard and the settings panel write the same profile fields; keep
    // the options and list parsing here so the two cannot drift apart.
    const PROJECT_TYPE_OPTIONS = [['product', '产品项目'], ['platform', '平台项目'], ['internal', '内部工具'], ['other', '其他']]
    const splitListText = (value) => String(value || '').split(/[,，\n]/).map((item) => item.trim()).filter(Boolean)
    const joinListText = (value) => (Array.isArray(value) ? value.join('，') : '')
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
        enterprise: '', departments: '', branch: '', dod: '', goals: '', workspacePath: '',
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
              systemScope: {
                platforms: splitListText(draft.enterprise),
              },
              enterpriseScope: {
                provinceCompanies: splitListText(draft.departments),
              },
              conventions: { branch: draft.branch, definitionOfDone: draft.dod },
              workspacePath: (draft.workspacePath || '').trim() || undefined,
            },
          })
          setDraft({ name: '', code: '', type: 'product', description: '', ownerOrg: '', ownerName: '', enterprise: '', departments: '', branch: '', dod: '', goals: '', workspacePath: '' })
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
            PROJECT_TYPE_OPTIONS.map(([value, text]) => h('option', { key: value, value }, text)))),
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
          h(Field, { key: 'd', label: '涉及部门（逗号分隔）' }, h('input', { value: draft.departments, onChange: set('departments'), style: Object.assign({ width: '100%' }, inputCss) })),
          h('div', { key: 'app-hint', style: { fontSize: 11, color: C.sub, marginBottom: T.space.md } },
            '产品信息不在创建时填写：创建后到「设置 → 项目记忆」补充类型与简介；需求分析里明确提出新应用时会自动登记（名称必填，其余字段后续可编辑）。'),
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
    function slicePage(list, page, size) {
      const step = size || PAGE_SIZE
      return list.slice((Math.max(1, page) - 1) * step, Math.max(1, page) * step)
    }

    function Pager(props) {
      const total = props.total || 0
      const size = props.size || PAGE_SIZE
      const pages = Math.max(1, Math.ceil(total / size))
      const at = Math.min(Math.max(1, props.page || 1), pages)
      const [jump, setJump] = useState('')
      if (pages <= 1 && !props.alwaysShow) return null
      const goTo = () => {
        const value = Number(jump)
        if (Number.isFinite(value) && value >= 1) props.onChange(Math.min(Math.floor(value), pages))
        setJump('')
      }
      return h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, padding: '6px 0', fontSize: T.font.meta, color: C.sub, flexWrap: 'wrap' } }, [
        h(Btn, { key: 'prev', small: true, disabled: at <= 1, onClick: () => props.onChange(at - 1) }, '上一页'),
        h('span', { key: 'at' }, '第 ' + at + ' / ' + pages + ' 页 · 共 ' + total + ' 条'),
        props.sizeOptions
          ? h('select', {
              key: 'size', value: size,
              onChange: (event) => props.onSizeChange && props.onSizeChange(Number(event.target.value)),
              style: { padding: '2px 6px', border: '1px solid ' + C.border, borderRadius: T.radius.box, background: C.layer1, color: C.text, fontSize: T.font.meta },
            }, props.sizeOptions.map((option) => h('option', { key: option, value: option }, option + ' 条/页')))
          : null,
        h('input', {
          key: 'jump', value: jump, placeholder: '页码',
          onChange: (event) => setJump(event.target.value.replace(/[^\d]/g, '')),
          onKeyDown: (event) => { if (event.key === 'Enter') goTo() },
          style: { width: 56, padding: '2px 6px', border: '1px solid ' + C.border, borderRadius: T.radius.box, background: C.layer1, color: C.text, fontSize: T.font.meta },
        }),
        h(Btn, { key: 'go', small: true, disabled: !jump, onClick: goTo }, '跳转'),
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
              h(Btn, { key: 'pub', busy: busy === 'pub', disabled: Boolean(detail.quality && !detail.quality.ready), title: detail.quality && !detail.quality.ready ? '纳入需求的说明书质检未全部通过，修复后再发布' : '', onClick: () => run('pub', async () => {
                const spec = (detail.specs || [])[0]
                if (!spec) throw new Error('先生成迭代说明书')
                await api('/iteration-specs/' + spec.id + '/publish', { method: 'POST', body: {} })
                await refreshDetail()
              }) }, '发布说明书'),
              h(Btn, { key: 'rel', tone: 'primary', busy: busy === 'rel', onClick: () => run('rel', async () => { await api('/projects/' + projectId + '/iterations/' + detailId + '/release', { method: 'POST', body: {} }); await refreshDetail() }) }, '发布迭代'),
            ]),
          ]),
          h('div', { key: 'stats', style: { fontSize: 12, color: C.sub, margin: '8px 0' } },
            '计划 ' + detail.plannedDays + ' / 容量 ' + detail.iteration.capacityDays + ' 人日' + (detail.overCapacity ? ' · 超容量' : '') + ' · 剩余 ' + detail.remainingDays + ' · 阻断 ' + (detail.blockers || []).length
              + (detail.quality ? ' · 质检通过 ' + detail.quality.pass + '/' + (detail.requirements || []).length : '')),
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
              h(Btn, {
                key: 'f', tone: 'primary',
                onClick: () => openPreview(previewPathOf('iteration-spec', { id: spec.id, annotated: true })),
              }, '预览'),
              h(Btn, {
                key: 'fa',
                onClick: () => openPreview(previewPathOf('iteration-spec', { id: spec.id })),
                title: '打开原始页面（不带标注）',
              }, '原版'),
              h('a', {
                key: 'w',
                href: absoluteHostUrl(API + '/iterations/' + detailId + '/specs/' + spec.id + '/export?format=docx'),
                target: '_blank',
                rel: 'noopener',
                style: { fontSize: T.font.small, color: C.brand, alignSelf: 'center' },
              }, 'Word'),
              spec.status !== 'published'
                ? h(Btn, { key: 'p', busy: busy === 'sp-' + spec.id, disabled: Boolean(detail.quality && !detail.quality.ready), title: detail.quality && !detail.quality.ready ? '纳入需求的说明书质检未全部通过，修复后再发布' : '', onClick: () => run('sp-' + spec.id, async () => { await api('/iteration-specs/' + spec.id + '/publish', { method: 'POST', body: {} }); await refreshDetail() }) }, '发布')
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



    /** 维护上传文档与产品的关联（可多选）。 */
    function DocProductsModal({ projectId, doc, onClose, onSaved }) {
      const appsApi = useApi(projectId ? '/projects/' + projectId + '/applications' : '')
      const current = useApi(projectId && doc ? '/projects/' + projectId + '/doc-products?relPath=' + encodeURIComponent(doc.relPath) : '')
      const [busy, setBusy] = useState('')
      const [error, setError] = useState(null)
      const [picked, setPicked] = useState(null)
      const products = (appsApi.data && appsApi.data.applications) || []
      const currentIds = ((current.data && current.data.products) || []).map((item) => item.id)
      const value = picked === null ? currentIds : picked
      async function save() {
        setBusy('save')
        setError(null)
        try {
          await api('/projects/' + projectId + '/doc-products', {
            method: 'PUT',
            body: { relPath: doc.relPath, productIds: value },
          })
          onSaved()
        } catch (err) {
          setError(err.message)
        } finally {
          setBusy('')
        }
      }
      return h(Modal, {
        title: '关联产品 · ' + (doc.name || doc.title || doc.relPath),
        onClose,
        footer: h(Btn, { key: 's', small: true, tone: 'primary', busy: busy === 'save', onClick: save }, '保存'),
      }, [
        error ? h(Notice, { key: 'e', text: error, tone: 'error', onClose: () => setError(null) }) : null,
        h('div', { key: 'h', style: { fontSize: 12, color: C.sub, marginBottom: 4 } }, doc.relPath),
        h('div', { key: 't', style: { fontSize: 12, color: C.sub, marginBottom: 10 } },
          '整理记忆时，助手会优先读取与本产品关联的上传文档；一个文档可关联多个产品。'),
        products.length
          ? h(ProductPickChips, { key: 'p', products, value, onChange: setPicked })
          : h('div', { key: 'n', style: { fontSize: 12, color: C.sub } }, '项目还没有产品，先在「项目记忆」页登记产品。'),
      ])
    }

    function DeliverablePreview({ detail, projectId }) {
      const preview = detail.preview || {}
      const item = detail.item || {}
      const artifactKind = { analysis: 'analysis', spec: 'spec', 'iteration-spec': 'iteration-spec', flowchart: 'flowchart', prototype: 'prototype' }[item.kind]
      const htmlBlock = (path, title, annotated) => h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } }, [
        h('div', { key: 'm', style: { fontSize: 12, color: C.sub } }, title + '：预览在新标签页打开，导出请使用下方按钮。'),
        h('div', { key: 'o', style: rowCss }, [
          h(Btn, { key: 'f', tone: 'primary', onClick: () => openPreview(path) }, '预览'),
          annotated ? h(Btn, {
            key: 'fa',
            onClick: () => openPreview(previewPathOf(artifactKind, { id: item.id })),
            title: '打开原始页面（不带标注）',
          }, '原版') : null,
        ]),
      ])
      if (artifactKind) {
        return htmlBlock(previewPathOf(artifactKind, { id: item.id, annotated: true }), item.title || '预览', true)
      }
      if (preview.type === 'markdown' && preview.htmlUrl) {
        return htmlBlock(preview.htmlUrl, detail.item?.title || '预览')
      }
      if (preview.type === 'markdown') {
        return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } }, [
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
          preview.url ? htmlBlock(preview.url, detail.item?.title || '预览') : h(Empty, { key: 'e', text: '该产物没有可预览的 HTML 正文。' }),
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
      const [busy, setBusy] = useState('')
      const fileRef = React.useRef(null)
      const skills = library.data ? library.data.skills || [] : []
      const pack = library.data ? library.data.pack || null : null
      async function syncPack() {
        setBusy('sync'); setNotice(null)
        try {
          const result = await api('/skills/sync', { method: 'POST', body: {} })
          const refreshed = (result.materializedProjects || []).length
          const upgraded = result.sync && result.sync.imported ? `已升级到 ${result.pack && result.pack.version ? result.pack.version : '新版本'}，` : ''
          setNotice({ text: `${upgraded}已刷新 ${refreshed} 个项目的技能副本。`, tone: 'ok' })
          if (library.reload) library.reload()
        } catch (err) {
          setNotice({ text: err.message, tone: 'error' })
        } finally {
          setBusy('')
        }
      }
      function importZip(file) {
        if (!file) return
        const reader = new FileReader()
        reader.onload = async () => {
          setBusy('import'); setNotice(null)
          try {
            const base64 = String(reader.result || '').split(',')[1] || ''
            const result = await api('/skills/import', { method: 'POST', body: { fileName: file.name, contentBase64: base64 } })
            const refreshed = (result.materializedProjects || []).length
            setNotice({ text: `技能包已导入${refreshed ? `，已刷新 ${refreshed} 个项目的技能副本` : ''}。`, tone: 'ok' })
            if (library.reload) library.reload()
          } catch (err) {
            setNotice({ text: err.message, tone: 'error' })
          } finally {
            setBusy('')
          }
        }
        reader.readAsDataURL(file)
      }
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10, fontSize: 13, color: C.text } }, [
        h('div', { key: 'h', style: { fontSize: 12, color: C.sub } }, '全局技能库；项目级的启用与环节绑定在「Pmdesk → 技能」中配置。'),
        pack ? h('div', {
          key: 'pack',
          style: {
            display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', padding: '8px 10px', borderRadius: 6,
            background: pack.stale ? '#fff7e8' : C.bg, border: '1px solid ' + (pack.stale ? '#f0d6a8' : C.border), fontSize: 12,
          },
        }, [
          h('span', { key: 't', style: { color: pack.stale ? C.warn : C.text } },
            `技能包 ${pack.name} · 当前 ${pack.version || '未安装'}${pack.seedVersion ? ' · 随包 ' + pack.seedVersion : ''}`),
          pack.stale ? h('span', { key: 's', style: { color: C.warn } }, '技能库落后于随包版本') : null,
          pack.stale ? h(Btn, { key: 'b', busy: busy === 'sync', onClick: syncPack }, '同步技能包') : null,
        ]) : null,
        notice ? h(Notice, { key: 'n', text: notice.text, tone: notice.tone, onClose: () => setNotice(null) }) : null,
        h('div', { key: 'bar', style: rowCss }, [
          h(Btn, { key: 'i', busy: busy === 'import', onClick: () => fileRef.current && fileRef.current.click() }, '导入技能包…'),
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
      const [notice, setNotice] = useState('')
      useEffect(() => {
        const data = profile.data && (profile.data.profile || profile.data)
        if (!data) return
        const scope = data.systemScope || {}
        const enterprise = data.enterpriseScope || {}
        const conventions = data.conventions || {}
        setForm({
          name: data.name || '',
          code: data.code || '',
          type: data.type || 'product',
          branch: conventions.branch || '',
          definitionOfDone: conventions.definitionOfDone || '',
          description: data.description || '',
          background: data.background || '',
          ownerOrg: data.ownerOrg || '',
          goals: (data.goals || []).join('\n'),
          platforms: joinListText(scope.platforms),
          applications: joinListText(scope.applications),
          modules: joinListText(scope.modules),
          excluded: joinListText(scope.excluded),
          systemNotes: scope.notes || '',
          mode: enterprise.mode === 'personalized' ? 'personalized' : 'unified',
          total: enterprise.total ? String(enterprise.total) : '',
          specialCompanies: joinListText(enterprise.specialCompanies),
          provinceCompanies: joinListText(enterprise.provinceCompanies),
          enterpriseNotes: enterprise.notes || '',
        })
      }, [profile.data])
      if (!projectId) return h(Empty, { text: '先选择一个项目。' })
      const loaded = profile.data && (profile.data.profile || profile.data)
      if (!loaded) return profile.error ? h(Notice, { text: profile.error, tone: 'error' }) : h(Spinner)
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
      const group = (key, title, children, hint) =>
        h('div', { key, style: Object.assign({}, card, { marginBottom: T.space.md }) }, [
          h('div', { key: 't', style: { fontSize: T.font.sub, fontWeight: 600, marginBottom: T.space.xs } }, title),
          hint ? h('div', { key: 'h', style: { fontSize: T.font.meta, color: C.sub, marginBottom: T.space.md } }, hint) : null,
          ...children,
        ])
      async function save() {
        setBusy(true)
        setError('')
        setNotice('')
        try {
          const result = await api('/projects/' + projectId + '/profile', {
            method: 'POST',
            body: {
              type: form.type,
              description: form.description,
              background: form.background,
              ownerOrg: form.ownerOrg,
              goals: form.goals.split('\n').map((line) => line.trim()).filter(Boolean),
              systemScope: {
                platforms: splitListText(form.platforms),
                applications: splitListText(form.applications),
                modules: splitListText(form.modules),
                excluded: splitListText(form.excluded),
                notes: form.systemNotes,
              },
              enterpriseScope: {
                mode: form.mode,
                total: Number(form.total) || 0,
                specialCompanies: splitListText(form.specialCompanies),
                provinceCompanies: splitListText(form.provinceCompanies),
                notes: form.enterpriseNotes,
              },
              conventions: { branch: form.branch, definitionOfDone: form.definitionOfDone },
            },
          })
          const synced = result.profile && result.profile.synced ? result.profile.synced : []
          setNotice(synced.length ? '已保存，并在项目记忆中自动登记 ' + synced.map((item) => item.name).join('、') : '已保存。')
          profile.reload()
          if (onSaved) onSaved()
        } catch (err) {
          setError(err.message)
        } finally {
          setBusy(false)
        }
      }
      const modeLabel = { unified: '统一建设', personalized: '个性化建设' }
      return h('div', null, [
        h('div', { key: 'h', style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: T.space.md } }, [
          h('strong', { key: 't', style: { fontSize: T.font.sub } }, '项目画像'),
          h('code', { key: 'c', style: { fontSize: T.font.meta, color: C.sub } }, loaded.code),
          h('span', { key: 'sp', style: { flex: 1 } }),
          h(Btn, { key: 's', tone: 'primary', busy, onClick: save }, '保存'),
        ]),
        error ? h(Notice, { key: 'e', text: error, tone: 'error' }) : null,
        notice ? h(Notice, { key: 'n', text: notice, tone: 'ok', onClose: () => setNotice('') }) : null,
        group('basic', '基本信息', [
          h('div', { key: 'ident', style: { display: 'flex', gap: T.space.md, marginBottom: T.space.md, fontSize: T.font.small } }, [
            h('span', { key: 'n' }, '名称：' + (loaded.name || '—')),
            h('span', { key: 'c', style: { color: C.sub } }, '编号：' + (loaded.code || '—') + '（名称与编号创建后不可修改）'),
          ]),
          h('div', { key: 'workspace', style: { marginBottom: T.space.md, fontSize: T.font.small } }, [
            h('div', { key: 'l', style: label }, '工作区'),
            h('code', { key: 'v', style: { display: 'block', padding: '6px 8px', borderRadius: T.radius.box, border: '1px solid ' + C.border, background: C.bg, color: C.text, wordBreak: 'break-all' } },
              loaded.workspacePath || '未配置，使用默认数据目录'),
            h('div', { key: 'h', style: { marginTop: 4, fontSize: T.font.meta, color: C.sub } },
              '需求会话、项目记忆会话、知识库会话与产物文件都落在该目录；目录移动不会自动同步到已有项目。'),
          ]),
          h('label', { key: 'type', style: { display: 'block', marginBottom: T.space.md } }, [
            h('span', { key: 'l', style: label }, '项目类型'),
            h('select', {
              key: 'v',
              value: form ? form.type : 'product',
              onChange: (e) => setForm((prev) => Object.assign({}, prev, { type: e.target.value })),
              style: Object.assign({ width: '100%' }, inputCss),
            }, PROJECT_TYPE_OPTIONS.map(([value, text]) => h('option', { key: value, value }, text))),
          ]),
          field('description', '一句话描述'),
          field('background', '背景', true),
          field('ownerOrg', '归属组织'),
          field('goals', '目标（每行一条）', true),
        ]),
        group('system', '系统范围', [
          field('platforms', '平台（多个用逗号分隔）'),
          field('applications', '应用（多个用逗号分隔）'),
          field('modules', '模块（多个用逗号分隔）'),
          field('excluded', '不纳入范围（多个用逗号分隔）'),
          field('systemNotes', '范围说明', true),
        ], '新增的平台与应用保存后自动登记到项目记忆，并建立对应的产品基线与设计规范目录。'),
        group('enterprise', '企业范围', [
          h('label', { key: 'mode', style: { display: 'block', marginBottom: T.space.md } }, [
            h('span', { key: 'l', style: label }, '建设模式'),
            h('select', {
              key: 'v',
              value: form ? form.mode : 'unified',
              onChange: (e) => setForm((prev) => Object.assign({}, prev, { mode: e.target.value })),
              style: Object.assign({ width: '100%' }, inputCss),
            }, Object.keys(modeLabel).map((key) => h('option', { key, value: key }, modeLabel[key]))),
          ]),
          field('total', '企业总数'),
          field('specialCompanies', '特殊企业（多个用逗号分隔）'),
          field('provinceCompanies', '省公司（多个用逗号分隔）'),
          field('enterpriseNotes', '企业范围说明', true),
        ], '用于方案中的覆盖范围、试点与推广口径。'),
        group('conventions', '交付约定', [
          field('branch', '分支约定'),
          field('definitionOfDone', '完成定义（DoD）', true),
        ], '创建项目时填写的约定，会话与交付检查会引用这些口径。'),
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
      const [pageSize, setPageSize] = useState(function () {
        try {
          const saved = Number(window.localStorage.getItem('pmdesk.auditsPageSize'))
          if ([10, 20, 50, 100].includes(saved)) return saved
        } catch (error) { /* ignore */ }
        return 20
      })
      const [action, setAction] = useState('')
      const [draftAction, setDraftAction] = useState('')
      const [page, setPage] = useState(1)
      const query = '?limit=' + pageSize + '&offset=' + ((page - 1) * pageSize)
        + (action ? '&action=' + encodeURIComponent(action) : '')
      const data = useApi(projectId ? '/projects/' + projectId + '/audits' + query : '')
      useEffect(() => { setPage(1) }, [action, pageSize])
      if (!projectId) return h(Empty, { text: '先选择一个项目。' })
      if (!data.data) return data.error ? h(Notice, { text: data.error, tone: 'error' }) : h(Spinner)
      const rows = data.data.audits || []
      const total = Number(data.data.total) || 0
      return h('div', { style: card }, [
        h('div', { key: 'h', style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: T.space.md } }, [
          h('strong', { key: 't', style: { fontSize: T.font.sub } }, '审计记录'),
          h('span', { key: 'c', style: { fontSize: T.font.meta, color: C.sub } }, '共 ' + total + ' 条'),
          h('span', { key: 'sp', style: { flex: 1 } }),
          h('input', {
            key: 'f', value: draftAction, placeholder: '动作过滤（精确匹配）',
            onChange: (event) => setDraftAction(event.target.value),
            onKeyDown: (event) => { if (event.key === 'Enter') setAction(String(draftAction).trim()) },
            style: { width: 220, padding: '6px 10px', border: '1px solid ' + C.border, borderRadius: T.radius.box, background: C.layer1, color: C.text, fontSize: 12 },
          }),
          h(Btn, { key: 'q', small: true, onClick: () => setAction(String(draftAction).trim()) }, '筛选'),
          action ? h(Btn, { key: 'cl', small: true, onClick: () => { setDraftAction(''); setAction('') } }, '清除') : null,
        ]),
        rows.length === 0
          ? h(Empty, { key: 'e', text: action ? '没有匹配的审计记录。' : '还没有审计记录。' })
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
        h(Pager, {
          key: 'pg', total, size: pageSize, page,
          onChange: setPage,
          sizeOptions: [10, 20, 50, 100],
          onSizeChange: (size) => {
            setPageSize(size)
            try { window.localStorage.setItem('pmdesk.auditsPageSize', String(size)) } catch (error) { /* ignore */ }
          },
        }),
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

    /**
     * 设置 → 项目记忆：项目记忆（项目画像/产品基线/设计规范）与产品记忆
     * （各产品的产品基线与设计规范）。记忆本体是工作区里的 Markdown，由技能
     * 生成提案、用户确认后落库；用户上传的原始材料一律进知识库，不在本页展示。
     */
    const MEMORY_CONTRACTS = {
      profile: {
        project: '项目基本信息、干系人信息与应用范围信息，由 prd-profile 技能持续收集更新。',
        skill: 'prd-profile',
      },
      baseline: {
        project: '全项目系统索引：每个应用、中心、平台的版本状态（规划中/实现中/已实现）、简介、关联系统与整体架构图。',
        product: '该产品已实现的功能清单与集成关系，每条事实标注来源出处（功能清单、操作手册、需求规格说明书）。',
        skill: 'pmdesk-baseline',
      },
      'design-spec': {
        project: '全项目通用设计规范，覆盖各端类型；可提供设计规范文档或链接作为来源。',
        product: '该产品的设计规范，按端类型分区（iOS、安卓、小程序、PC web端、PC 客户端、SDK、H5）；可提供设计规范文档、链接或截图作为来源。',
        skill: 'prd-design-spec',
      },
    }
    const UPLOAD_ACCEPT = '.md,.markdown,.txt,.html,.htm,.json,.csv,.doc,.pdf,.docx,.xlsx,.ppt,.pptx,.png,.jpg,.jpeg,.gif,.webp'

    /** 记忆卡通用片段：状态、契约说明、待确认记忆与来源补充入口。 */
    const MEMORY_STATUS_LABEL = { active: '当前', stale: '待更新', missing: '未生成' }
    const MEMORY_STATUS_TONE = (status) => (status === 'active' ? C.ok : status === 'stale' ? C.warn : C.idle)

    /** 关联产品多选：一组可切换的产品 chip。 */
    function ProductPickChips({ products, value, onChange }) {
      const toggle = (id) => {
        const next = value.includes(id) ? value.filter((item) => item !== id) : value.concat([id])
        onChange(next)
      }
      return h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
        products.map((product) => {
          const on = value.includes(product.id)
          return h('button', {
            key: product.id,
            type: 'button',
            onClick: () => toggle(product.id),
            style: {
              fontSize: 12,
              padding: '3px 10px',
              borderRadius: T.radius.pill,
              cursor: 'pointer',
              border: '1px solid ' + (on ? 'transparent' : C.border2),
              background: on ? C.brand : C.layer1,
              color: on ? C.onPrimary : C.text,
            },
          }, product.name)
        }))
    }

    /** 待确认记忆弹框：查看会话生成的提案，逐条或批量采纳/拒绝。 */
    function ConfirmMemoryModal({ projectId, applicationId, kind, label, items, onReload, onClose }) {
      const [busy, setBusy] = useState('')
      const [error, setError] = useState(null)
      const [expanded, setExpanded] = useState('')
      const scoped = items.filter((item) => item.kind === kind)
      const pending = scoped.filter((item) => item.status === 'pending')
      const decided = scoped.filter((item) => item.status !== 'pending')
      const statusLabel = { applied: '已采纳', discarded: '已拒绝', failed: '失败', superseded: '已作废' }

      async function decide(ids, decision) {
        if (!ids.length) return
        const key = ids.length === 1 ? ids[0] + '-' + decision : 'all-' + decision
        setBusy(key)
        setError(null)
        try {
          const result = await api('/projects/' + projectId + '/memory/proposals/decide', {
            method: 'POST',
            body: { ids, decision },
          })
          const done = decision === 'apply' ? result.applied : result.discarded
          const failed = result.results.filter((row) => !row.ok)
          if (failed.length) {
            setError((decision === 'apply' ? '采纳' : '拒绝') + '成功 ' + done + ' 条，失败 ' + failed.length + ' 条：' + failed.map((row) => row.error).join('；'))
          }
          onReload()
        } catch (err) {
          setError(err.message)
        } finally {
          setBusy('')
        }
      }

      function itemCard(item) {
        const open = expanded === item.id
        return h('div', { key: item.id, style: { border: '1px solid ' + C.border, borderRadius: T.radius.box, padding: '10px 12px', background: C.layer1 } }, [
          h('div', { key: 'r1', style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } }, [
            h('strong', { key: 's', style: { fontSize: 13, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, item.summary || '（无摘要）'),
            h(Chip, { key: 'src', tone: item.source === 'agent' ? C.brand : C.idle }, item.source === 'agent' ? '会话' : '页面'),
            h('span', { key: 't', style: { fontSize: T.font.meta, color: C.sub } }, fmt(item.createdAt)),
          ]),
          h('div', { key: 'r2', style: { display: 'flex', alignItems: 'center', gap: 8, marginTop: 6 } }, [
            h(Btn, { key: 'x', small: true, onClick: () => setExpanded(open ? '' : item.id) }, open ? '收起内容' : '查看内容'),
            h('span', { key: 'sp', style: { flex: 1 } }),
            h(Btn, {
              key: 'd', small: true, busy: busy === item.id + '-discard',
              onClick: () => decide([item.id], 'discard'),
            }, '拒绝'),
            h(Btn, {
              key: 'a', small: true, tone: 'primary', busy: busy === item.id + '-apply',
              onClick: () => decide([item.id], 'apply'),
            }, '采纳'),
          ]),
          open
            ? h('div', { key: 'body', style: { marginTop: 8 } }, [
                h('pre', { key: 'c', style: { whiteSpace: 'pre-wrap', fontSize: 12, lineHeight: 1.6, background: C.bg, padding: 10, borderRadius: 6, maxHeight: 300, overflow: 'auto' } },
                  item.content || '（正文为空）'),
                item.basis && item.basis.length
                  ? h('div', { key: 'b', style: { marginTop: 6, fontSize: 11, color: C.sub } },
                      '依据：' + item.basis.map((entry) => (typeof entry === 'string' ? entry : entry.name || entry.title || JSON.stringify(entry))).join('、'))
                  : null,
              ])
            : null,
        ])
      }

      return h(Modal, { title: '待确认记忆 · ' + label, onClose, wide: true }, [
        error ? h(Notice, { key: 'e', text: error, tone: 'error', onClose: () => setError(null) }) : null,
        h('div', { key: 'hint', style: { fontSize: 12, color: C.sub, marginBottom: 10, lineHeight: 1.6 } },
          '会话生成的记忆提案在这里确认：采纳后写入工作区对应 Markdown 文件并成为正式版本；拒绝仅标记，不写文件。'),
        pending.length
          ? h('div', { key: 'p', style: { display: 'flex', flexDirection: 'column', gap: 8 } }, [
              h('div', { key: 'bar', style: { display: 'flex', alignItems: 'center', gap: 8 } }, [
                h('strong', { key: 't', style: { fontSize: 13, flex: 1 } }, '待确认（' + pending.length + '）'),
                h(Btn, { key: 'ra', small: true, busy: busy === 'all-discard', onClick: () => decide(pending.map((item) => item.id), 'discard') }, '全部拒绝'),
                h(Btn, { key: 'aa', small: true, tone: 'primary', busy: busy === 'all-apply', onClick: () => decide(pending.map((item) => item.id), 'apply') }, '全部采纳'),
              ]),
              pending.map(itemCard),
            ])
          : h(Empty, { key: 'np', text: '当前没有待确认的提案。' }),
        decided.length
          ? h('div', { key: 'd', style: { marginTop: 14, display: 'flex', flexDirection: 'column', gap: 6 } }, [
              h('strong', { key: 't', style: { fontSize: 13, marginBottom: 2 } }, '已处理（' + decided.length + '）'),
              decided.map((item) => h('div', { key: item.id, style: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: C.sub } }, [
                h(Chip, { key: 's', tone: item.status === 'applied' ? C.ok : C.idle }, statusLabel[item.status] || item.status),
                h('span', { key: 'm', style: { flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, item.summary || '（无摘要）'),
                h('span', { key: 't', style: { fontSize: T.font.meta } }, fmt(item.createdAt)),
              ])),
            ])
          : null,
      ])
    }

    /** 事实来源一行：无来源提示待核实，有来源展示出处与证据类型。 */
    function FactSourceLine({ source }) {
      if (!source) return h('span', { style: { fontSize: 11, color: C.warn } }, '无来源（待核实）')
      const part = source.relPath || source.url || source.sessionId || source.type
      const pos = [
        source.heading,
        source.quote ? '「' + String(source.quote).slice(0, 40) + '」' : '',
        source.evidence ? '证据：' + source.evidence : '',
      ].filter(Boolean).join(' ')
      return h('span', { style: { fontSize: 11, color: C.sub } }, '来源：' + part + (pos ? ' ' + pos : ''))
    }

    function FactItemCard({ item, busy, onDecide, onHistory }) {
      const scopeLabel = { user: '用户级', project: '项目级', product: '产品级' }
      return h('div', { style: { border: '1px solid ' + C.border, borderRadius: T.radius.box, padding: '10px 12px', background: C.layer1 } }, [
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } }, [
          h('strong', { style: { fontSize: 13, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, item.subject || '事实'),
          h(Chip, { tone: C.idle }, scopeLabel[item.scope] || item.scope),
          h(Chip, { tone: C.brand }, item.kindLabel || item.kind),
          h(Chip, { tone: C.warn }, item.factTypeLabel || item.factType),
        ]),
        h('div', { style: { fontSize: 12, marginTop: 6, lineHeight: 1.6 } }, item.statement),
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, marginTop: 6, flexWrap: 'wrap' } }, [
          h(FactSourceLine, { source: item.source }),
          h('span', { style: { flex: 1 } }),
          h('span', { style: { fontSize: T.font.meta, color: C.sub } }, fmt(item.createdAt)),
          onHistory ? h(Btn, { small: true, onClick: () => onHistory(item) }, '历史') : null,
          h(Btn, { small: true, busy: busy === item.id + '-reject', onClick: () => onDecide([item.id], 'reject') }, '拒绝'),
          h(Btn, { small: true, tone: 'primary', busy: busy === item.id + '-adopt', onClick: () => onDecide([item.id], 'adopt') }, '采纳'),
        ]),
      ])
    }

    /** 事实托盘：会话提取的候选事实，逐条或批量采纳/拒绝。 */
    function FactTrayModal({ projectId, applicationId, onReload, onClose }) {
      const scope = applicationId ? 'product' : 'project'
      const factsApi = useApi('/projects/' + projectId + '/memory/facts?status=proposed&limit=300')
      const [busy, setBusy] = useState('')
      const [error, setError] = useState(null)
      const [historyFact, setHistoryFact] = useState(null)
      const items = ((factsApi.data && factsApi.data.items) || []).filter((item) => item.scope === scope)

      async function decide(ids, decision) {
        if (!ids.length) return
        const key = ids.length === 1 ? ids[0] + '-' + decision : 'all-' + decision
        setBusy(key)
        setError(null)
        try {
          await api('/projects/' + projectId + '/memory/facts/decide', { method: 'POST', body: { ids, decision } })
          onReload()
        } catch (err) {
          setError(err.message)
        } finally {
          setBusy('')
        }
      }

      return h(Modal, { title: '待确认事实 · ' + (applicationId ? '产品级' : '项目级'), onClose, wide: true }, [
        error ? h(Notice, { key: 'e', text: error, tone: 'error', onClose: () => setError(null) }) : null,
        h('div', { key: 'hint', style: { fontSize: 12, color: C.sub, marginBottom: 10, lineHeight: 1.6 } },
          '助手在会话中提取的事实先进入托盘：采纳后写入事实文档的机器区并生效，拒绝只标记不写文件；同一主题的不同陈述会进入冲突组。'),
        items.length
          ? h('div', { key: 'list', style: { display: 'flex', flexDirection: 'column', gap: 8 } }, [
              h('div', { key: 'bar', style: { display: 'flex', alignItems: 'center', gap: 8 } }, [
                h('strong', { key: 't', style: { fontSize: 13, flex: 1 } }, '待确认（' + items.length + '）'),
                h(Btn, { key: 'ra', small: true, busy: busy === 'all-reject', onClick: () => decide(items.map((item) => item.id), 'reject') }, '全部拒绝'),
                h(Btn, { key: 'aa', small: true, tone: 'primary', busy: busy === 'all-adopt', onClick: () => decide(items.map((item) => item.id), 'adopt') }, '全部采纳'),
              ]),
              items.map((item) => h(FactItemCard, {
                key: item.id, item, busy, onDecide: decide,
                onHistory: () => setHistoryFact(item),
              })),
            ])
          : h(Empty, { key: 'np', text: '当前没有待确认的事实。' }),
        historyFact
          ? h(FactHistoryModal, {
              key: 'fh',
              path: '/projects/' + projectId + '/memory/facts/' + encodeURIComponent(historyFact.id) + '/history',
              onClose: () => setHistoryFact(null),
            })
          : null,
      ])
    }

    /** 冲突视图：同一主题的不同陈述分组，逐条采纳或拒绝。 */
    function FactConflictsModal({ projectId, applicationId, onReload, onClose }) {
      const scope = applicationId ? 'product' : 'project'
      const conflictsApi = useApi('/projects/' + projectId + '/memory/facts/conflicts')
      const [busy, setBusy] = useState('')
      const [error, setError] = useState(null)
      const [historyFact, setHistoryFact] = useState(null)
      const groups = ((conflictsApi.data && conflictsApi.data.conflicts) || [])
        .map((group) => ({ ...group, items: (group.items || []).filter((item) => item.scope === scope) }))
        .filter((group) => group.items.length > 1)

      async function decide(ids, decision) {
        if (!ids.length) return
        const key = ids.length === 1 ? ids[0] + '-' + decision : 'all-' + decision
        setBusy(key)
        setError(null)
        try {
          await api('/projects/' + projectId + '/memory/facts/decide', { method: 'POST', body: { ids, decision } })
          onReload()
        } catch (err) {
          setError(err.message)
        } finally {
          setBusy('')
        }
      }

      return h(Modal, { title: '事实冲突', onClose, wide: true }, [
        error ? h(Notice, { key: 'e', text: error, tone: 'error', onClose: () => setError(null) }) : null,
        h('div', { key: 'hint', style: { fontSize: 12, color: C.sub, marginBottom: 10, lineHeight: 1.6 } },
          '同一主题存在多条不同陈述：采纳一条生效，其余建议拒绝；也可全部拒绝等待重新提取。'),
        groups.length
          ? h('div', { key: 'list', style: { display: 'flex', flexDirection: 'column', gap: 12 } },
              groups.map((group) => h('div', {
                key: group.group,
                style: { border: '1px solid ' + C.warn, borderRadius: T.radius.box, padding: '10px 12px', background: C.layer1, display: 'flex', flexDirection: 'column', gap: 8 },
              }, [
                h('div', { key: 'h', style: { fontSize: 12, color: C.sub } },
                  '冲突组 · ' + (group.items[0].subject || '无主题') + (group.items[0].predicate ? ' ' + group.items[0].predicate : '')),
                group.items.map((item) => h(FactItemCard, {
                  key: item.id, item, busy, onDecide: decide,
                  onHistory: () => setHistoryFact(item),
                })),
              ])))
          : h(Empty, { key: 'nc', text: '当前没有冲突。' }),
        historyFact
          ? h(FactHistoryModal, {
              key: 'fh',
              path: '/projects/' + projectId + '/memory/facts/' + encodeURIComponent(historyFact.id) + '/history',
              onClose: () => setHistoryFact(null),
            })
          : null,
      ])
    }

    /** 事实版本历史：字段级变更按编辑事件分组，最新在前。 */
    function FactHistoryModal({ path, onClose }) {
      const data = useApi(path)
      const history = data.data || null
      const fact = history ? history.fact : null
      const events = history ? history.events : []
      return h(Modal, { title: '事实历史', onClose, wide: true }, [
        data.error ? h(Notice, { key: 'e', text: data.error, tone: 'error' }) : null,
        !history
          ? h('div', { key: 'l', style: { fontSize: 12, color: C.sub, padding: '10px 0' } }, '加载中…')
          : h('div', { key: 'b', style: { display: 'flex', flexDirection: 'column', gap: 10 } }, [
              fact ? h('div', { key: 'f', style: { border: '1px solid ' + C.border, borderRadius: T.radius.box, padding: '10px 12px', background: C.layer1 } }, [
                h('div', { key: 'h', style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } }, [
                  h('strong', { key: 's', style: { fontSize: 13, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, fact.subject || '事实'),
                  h(Chip, { key: 'st', tone: C.idle }, fact.statusLabel || fact.status),
                  h(Chip, { key: 'k', tone: C.brand }, fact.kindLabel || fact.kind),
                  h(Chip, { key: 't', tone: C.warn }, fact.factTypeLabel || fact.factType),
                ]),
                h('div', { key: 's2', style: { fontSize: 12, marginTop: 6, lineHeight: 1.6 } }, fact.statement),
                h('div', { key: 'src', style: { marginTop: 4 } }, h(FactSourceLine, { source: fact.source })),
              ]) : null,
              events.length
                ? events.map((event) => h('div', {
                    key: event.id,
                    style: { border: '1px solid ' + C.border, borderRadius: T.radius.box, padding: '8px 10px', background: C.layer1 },
                  }, [
                    h('div', { key: 'h', style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 11, color: C.sub, marginBottom: 4 } }, [
                      h('strong', { key: 't', style: { color: C.text, fontSize: 12, fontWeight: 500 } }, fmt(event.createdAt)),
                      event.actorId ? h('span', { key: 'a' }, event.actorId) : null,
                    ]),
                    event.changes.map((change, index) => h('div', { key: index, style: { fontSize: 12, lineHeight: 1.6, marginTop: 2, minWidth: 0, overflowWrap: 'anywhere' } }, [
                      h('span', { key: 'l', style: { color: C.sub } }, change.label + '：'),
                      h('span', { key: 'b', style: { color: C.warn, textDecoration: 'line-through' } }, String(change.before ?? '（空）')),
                      ' → ',
                      h('span', { key: 'a', style: { color: C.ok } }, String(change.after ?? '（空）')),
                    ])),
                  ]))
                : h(Empty, { key: 'ne', text: '还没有变更记录。' }),
            ]),
      ])
    }

    /** 事实与功能索引的一致性检查：展示漂移清单，修复以事实为准。 */
    function FactConsistencyModal({ projectId, onReload, onClose }) {
      const data = useApi('/projects/' + projectId + '/memory/consistency')
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState(null)
      const items = (data.data && data.data.items) || []
      const canFix = actRole === 'pm' || actRole === 'admin'
      const typeLabel = {
        fact_missing_feature: '已实现事实缺少功能条目',
        feature_fact_superseded: '功能条目来源事实已失效',
        feature_fact_stale: '功能条目落后于来源事实',
        feature_evidence_missing: '已实现功能缺少来源证据',
      }
      async function fix() {
        setBusy(true)
        setError(null)
        try {
          await api('/projects/' + projectId + '/memory/consistency', { method: 'POST', body: {} })
          data.reload()
          if (onReload) onReload()
        } catch (err) {
          setError(err.message)
        } finally {
          setBusy(false)
        }
      }
      return h(Modal, { title: '一致性检查', onClose, wide: true }, [
        error ? h(Notice, { key: 'e', text: error, tone: 'error', onClose: () => setError(null) }) : null,
        h('div', { key: 'hint', style: { fontSize: 12, color: C.sub, marginBottom: 10, lineHeight: 1.6 } },
          '核对已确认事实与产品功能索引是否一致；修复时以事实为准：失效事实停用对应功能条目，已实现事实重建缺失条目。'),
        data.error
          ? h(Notice, { key: 'de', text: data.error, tone: 'error' })
          : items.length
            ? h('div', { key: 'list', style: { display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 10 } },
                items.map((item, index) => h('div', {
                  key: index,
                  style: { border: '1px solid ' + C.warn, borderRadius: T.radius.box, padding: '8px 10px', background: C.layer1, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
                }, [
                  h(Chip, { key: 't', tone: C.warn }, typeLabel[item.type] || item.type),
                  h('span', { key: 'n', style: { flex: 1, fontSize: 12, minWidth: 0 } }, item.name || item.featureId || item.factId || ''),
                  h('span', { key: 'd', style: { fontSize: 11, color: C.sub, flexBasis: '100%' } }, item.detail || ''),
                ])))
            : h(Empty, { key: 'ok', text: '事实与功能索引一致。' }),
        items.length
          ? h('div', { key: 'ops', style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } }, [
              canFix
                ? h(Btn, { key: 'fix', small: true, tone: 'primary', busy, onClick: fix }, '修复以上问题（以事实为准）')
                : h('span', { key: 'hint', style: { fontSize: 11, color: C.sub } }, '当前角色只可查看，修复需要产品经理或管理员。'),
            ])
          : null,
      ])
    }

    /** 项目级上传前的关联产品选择。 */
    function UploadPickModal({ projectId, pick, products, onClose, onUploaded }) {
      const [busy, setBusy] = useState('')
      const [error, setError] = useState(null)
      const [productIds, setProductIds] = useState([])
      const sectionLabel = { functions: '功能清单', manual: '操作手册', spec: '需求规格说明书', design: '设计文档/截图' }

      async function upload() {
        setBusy('upload')
        setError(null)
        try {
          const body = { section: pick.kind, name: pick.file.name, contentBase64: pick.base64, productIds }
          const result = await api('/projects/' + projectId + '/docs/upload', { method: 'POST', body })
          onUploaded(result.doc)
        } catch (err) {
          setError(err.message)
        } finally {
          setBusy('')
        }
      }

      return h(Modal, {
        title: '上传' + (sectionLabel[pick.kind] || '') + ' · 关联产品',
        onClose,
        footer: h(Btn, { key: 'u', small: true, tone: 'primary', busy: busy === 'upload', onClick: upload }, '上传'),
      }, [
        error ? h(Notice, { key: 'e', text: error, tone: 'error', onClose: () => setError(null) }) : null,
        h('div', { key: 'f', style: { fontSize: 12, color: C.text, marginBottom: 10 } },
          pick.file.name + '（' + Math.round(pick.file.size / 1024) + ' KB）'),
        h('label', { key: 'l', style: { display: 'block', fontSize: 12, color: C.sub, marginBottom: 6 } }, '关联产品（可多选；不选表示仅项目级）'),
        products.length
          ? h(ProductPickChips, { key: 'p', products, value: productIds, onChange: setProductIds })
          : h('div', { key: 'n', style: { fontSize: 12, color: C.sub } }, '项目还没有产品，先按项目级保存。'),
      ])
    }

    /** 记忆文档查看/编辑弹窗：载入工作区正文；编辑保存走人工修订接口（baseHash 冲突校验）。 */
    function MemoryDocModal({ projectId, applicationId, kind, label, startMode, onClose, onSaved }) {
      const memPath = '/projects/' + projectId + '/memory/' + encodeURIComponent(kind)
        + (applicationId ? '?applicationId=' + encodeURIComponent(applicationId) : '')
      const [doc, setDoc] = useState(null)
      const [mode, setMode] = useState(startMode === 'edit' ? 'edit' : 'view')
      const [draft, setDraft] = useState('')
      const [busy, setBusy] = useState('')
      const [error, setError] = useState(null)
      const [notice, setNotice] = useState(null)

      async function load() {
        setBusy('load')
        setError(null)
        setNotice(null)
        try {
          const res = await api(memPath)
          setDoc(res)
          setDraft(res.content || '')
        } catch (err) {
          setError(err.message)
        } finally {
          setBusy('')
        }
      }
      useEffect(() => { load() }, [])

      async function save() {
        const text = String(draft || '').trim()
        if (!text) { setError('正文不能为空。'); return }
        setBusy('save')
        setError(null)
        setNotice(null)
        try {
          const body = { content: text, baseHash: doc.doc && doc.doc.contentHash }
          if (applicationId) body.applicationId = applicationId
          const result = await api(memPath, { method: 'POST', body })
          if (result.unchanged) {
            setNotice({ text: '内容没有变化，未产生新版本。', tone: 'warn' })
          } else {
            setNotice({ text: '已保存 V' + result.version + '；修改前版本已备份：' + (result.backup || '—'), tone: 'ok' })
            if (onSaved) onSaved()
          }
          await load()
        } catch (err) {
          if (err.code === 'MEMORY_CONFLICT') {
            setError('记忆文档已被修改，请点「重新加载」获取最新内容后再编辑。')
          } else {
            setError(err.message)
          }
        } finally {
          setBusy('')
        }
      }

      const meta = doc && doc.doc
      const missing = !doc || !meta || doc.status === 'missing'
      const missingFile = doc && meta && doc.status === 'missing-file'
      const title = meta && meta.label ? meta.label + (kind === 'facts' ? '（事实文档）' : '') : (label || kind)
      const bodyCss = { width: '100%', minHeight: '40vh', padding: '10px', fontSize: 12, lineHeight: 1.7, fontFamily: 'Consolas, "Courier New", monospace', boxSizing: 'border-box', border: '1px solid ' + C.border, borderRadius: T.radius.box, background: C.bg, color: C.text, resize: 'vertical' }
      return h(Modal, {
        title: title + ' · ' + (mode === 'edit' ? '编辑' : '查看'),
        onClose, wide: true,
        footer: [
          mode === 'view'
            ? h(Btn, {
                key: 'ed', small: true, tone: 'primary', disabled: missing || missingFile,
                onClick: () => { setMode('edit'); setError(null); setNotice(null) },
              }, '编辑')
            : h(Btn, { key: 'rl', small: true, busy: busy === 'load', title: '放弃当前修改，重新载入最新正文', onClick: load }, '重新加载'),
          mode === 'edit'
            ? h(Btn, { key: 'sv', small: true, tone: 'primary', disabled: missing || missingFile, busy: busy === 'save', onClick: save }, '保存')
            : null,
          mode === 'edit'
            ? h(Btn, { key: 'cc', small: true, onClick: () => { setMode('view'); setError(null); setNotice(null); setDraft(doc && doc.content ? doc.content : '') } }, '取消')
            : h(Btn, { key: 'cl', small: true, onClick: onClose }, '关闭'),
        ],
      }, [
        error ? h(Notice, { key: 'e', text: error, tone: 'error', onClose: () => setError(null) }) : null,
        notice ? h(Notice, { key: 'n', text: notice.text, tone: notice.tone, onClose: () => setNotice(null) }) : null,
        busy === 'load' && !doc ? h(Spinner, { key: 's' })
          : missing
            ? h(Empty, { key: 'm', text: '该记忆文档尚未生成，可先在记忆管理点「立即整理」生成后再查看。' })
            : h('div', { key: 'b', style: { display: 'flex', flexDirection: 'column', gap: 8 } }, [
                missingFile
                  ? h('div', { key: 'mf', style: { fontSize: 12, color: C.warn } }, '工作区文件缺失，建议重新生成记忆文档。')
                  : null,
                h('div', { key: 'meta', style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 12, color: C.sub } }, [
                  h('span', { key: 'v' }, 'V' + meta.version + ' · 更新于 ' + fmtShort(meta.updatedAt)),
                  h('code', { key: 'p', style: { fontSize: T.font.meta } }, meta.relPath),
                  doc.fallback ? h(Chip, { key: 'fb', tone: C.warn }, '内容来自项目级回退') : null,
                ]),
                mode === 'view'
                  ? h('pre', { key: 'pre', style: { whiteSpace: 'pre-wrap', fontSize: 12, lineHeight: 1.7, background: C.bg, padding: 12, borderRadius: T.radius.box, maxHeight: '60vh', overflow: 'auto', margin: 0 } },
                      doc.content || '（正文为空）')
                  : h('textarea', {
                      key: 'ta', value: draft, style: bodyCss,
                      onChange: (event) => setDraft(event.target.value),
                    }),
              ]),
      ])
    }

    /** 一类记忆的已上传材料清单：原文预览 / 下载 / 无材料提示。 */
    function MemoryMaterialsModal({ projectId, applicationId, kind, label, onClose }) {
      const path = '/projects/' + projectId + '/memory/' + encodeURIComponent(kind) + '/materials'
        + (applicationId ? '?applicationId=' + encodeURIComponent(applicationId) : '')
      const [busy, setBusy] = useState(true)
      const [error, setError] = useState(null)
      const [items, setItems] = useState([])

      async function load() {
        setBusy(true)
        setError(null)
        try {
          const res = await api(path)
          setItems(Array.isArray(res.materials) ? res.materials : [])
        } catch (err) {
          setError(err.message)
        } finally {
          setBusy(false)
        }
      }
      useEffect(() => { load() }, [])

      return h(Modal, {
        title: label + ' · 已上传材料（' + items.length + '）',
        onClose,
        footer: [
          h(Btn, { key: 'rl', small: true, busy, onClick: load }, '刷新'),
          h(Btn, { key: 'cl', small: true, onClick: onClose }, '关闭'),
        ],
      }, [
        error ? h(Notice, { key: 'e', text: error, tone: 'error', onClose: () => setError(null) }) : null,
        busy
          ? h(Spinner, { key: 's' })
          : items.length === 0
            ? h(Empty, { key: 'm', text: '尚无上传材料：先在上方「补充来源」上传材料，或点「立即整理」生成记忆。' })
            : h('div', { key: 'l', style: { display: 'flex', flexDirection: 'column', gap: 8 } },
                items.map((item) => h('div', {
                  key: item.relPath,
                  style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', padding: '8px 10px', border: '1px solid ' + C.border2, borderRadius: T.radius.box, background: C.layer1 },
                }, [
                  h('span', { key: 'n', style: { flex: 1, fontSize: 12, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, item.name),
                  h(Chip, { key: 's', tone: C.idle }, item.sectionLabel || item.section),
                  h('span', { key: 'r', style: { fontSize: 11, color: C.sub } }, item.readable ? '可提取正文' : '截图或不可提取'),
                  h(Btn, { key: 'o', small: true, onClick: () => openSourceFile(projectId, item.relPath) }, '原文'),
                  h(Btn, { key: 'd', small: true, onClick: () => downloadFile('/projects/' + projectId + '/docs/file?path=' + encodeURIComponent(item.relPath), item.name) }, '下载'),
                ])),
              ),
      ])
    }

    /** 一类记忆的卡片组：状态、契约说明与来源补充入口；查看详情/编辑走弹窗，卡片点击打开独立预览页。 */
    function MemoryPanel({ projectId, applicationId }) {
      const query = applicationId ? '?applicationId=' + encodeURIComponent(applicationId) : ''
      const data = useApi(projectId ? '/projects/' + projectId + '/memory' + query : '')
      const proposalApi = useApi(projectId ? '/projects/' + projectId + '/memory/proposals' + (query ? query + '&' : '?') + 'status=all&limit=200' : '')
      const appsApi = useApi(projectId ? '/projects/' + projectId + '/applications' : '')
      const factsApi = useApi(projectId ? '/projects/' + projectId + '/memory/facts' + (query ? query + '&' : '?') + 'status=proposed&limit=300' : '')
      const conflictsApi = useApi(projectId ? '/projects/' + projectId + '/memory/facts/conflicts' : '')
      const factsDocApi = useApi(projectId ? '/projects/' + projectId + '/memory/facts/doc' + query : '')
      const [busy, setBusy] = useState('')
      const [notice, setNotice] = useState(null)
      const [linkDoc, setLinkDoc] = useState(null)
      const [linkDraft, setLinkDraft] = useState('')
      const [linkProducts, setLinkProducts] = useState([])
      const [uploadPick, setUploadPick] = useState(null)
      const [confirmDoc, setConfirmDoc] = useState(null)
      const [memView, setMemView] = useState(null)
      const [materialsDoc, setMaterialsDoc] = useState(null)
      const [followup, setFollowup] = useState('')
      const [factsModal, setFactsModal] = useState(null)
      const [importBusy, setImportBusy] = useState(false)
      const [importManualBusy, setImportManualBusy] = useState(false)
      const docs = (data.data && data.data.memory) || []
      const proposals = (proposalApi.data && proposalApi.data.items) || []
      const products = (appsApi.data && appsApi.data.applications) || []
      const factScope = applicationId ? 'product' : 'project'
      const proposedFacts = ((factsApi.data && factsApi.data.items) || []).filter((item) => item.scope === factScope)
      const conflictGroups = ((conflictsApi.data && conflictsApi.data.conflicts) || []).filter((group) => (group.items || []).some((item) => item.scope === factScope))
      const factDoc = factsDocApi.data || null
      const pendingByKind = {}
      for (const item of proposals) {
        if (item.status !== 'pending' || !item.kind) continue
        pendingByKind[item.kind] = (pendingByKind[item.kind] || 0) + 1
      }

      function reloadFacts() {
        factsApi.reload()
        conflictsApi.reload()
        factsDocApi.reload()
        data.reload()
      }

      async function importExternalFacts() {
        setImportBusy(true)
        try {
          const result = await api('/projects/' + projectId + '/memory/facts/doc/import-external' + query, { method: 'POST', body: {} })
          setNotice({ text: '已导入 ' + result.imported + ' 条候选事实，请在事实托盘确认。', tone: 'ok' })
          reloadFacts()
        } catch (error) {
          setNotice({ text: error.message, tone: 'error' })
        } finally {
          setImportBusy(false)
        }
      }

      async function importManualFacts() {
        setImportManualBusy(true)
        try {
          const result = await api('/projects/' + projectId + '/memory/facts/doc/import-manual' + query, { method: 'POST', body: {} })
          setNotice({
            text: result.imported
              ? '已导入 ' + result.imported + ' 条人工区候选事实，请在事实托盘确认。'
              : (result.message || '人工区没有可导入的内容。'),
            tone: result.imported ? 'ok' : 'warn',
          })
          reloadFacts()
        } catch (error) {
          setNotice({ text: error.message, tone: 'error' })
        } finally {
          setImportManualBusy(false)
        }
      }

      async function checkFollowup() {
        try {
          const fresh = await api('/projects/' + projectId + '/memory' + query)
          const memory = (fresh && fresh.memory) || []
          const left = memory.filter((doc) => doc.status === 'missing' || doc.status === 'stale')
          setFollowup(left.length ? left.map((doc) => doc.label).join('、') : '')
        } catch {
          /* 刷新失败时保留原提示 */
        }
      }

      async function refreshMemory() {
        setBusy('refresh')
        setNotice(null)
        try {
          const res = await api('/projects/' + projectId + '/memory/refresh', {
            method: 'POST',
            body: applicationId ? { applicationId } : {},
          })
          await api('/session/project/say', { method: 'POST', body: { projectId, text: res.prompt } })
          setNotice({ text: '已在项目会话中发起整理；助手生成提案后需在工作台确认，确认后才写入文件。', tone: 'ok' })
          setFollowup('')
          data.reload()
        } catch (error) {
          setNotice({ text: error.message, tone: 'error' })
        } finally {
          setBusy('')
        }
      }

      function pickUpload(kind) {
        const input = document.createElement('input')
        input.type = 'file'
        input.accept = UPLOAD_ACCEPT
        input.onchange = async () => {
          const file = input.files && input.files[0]
          if (!file) return
          if (file.size > 50 * 1024 * 1024) { setNotice({ text: '文件超过 50 MB 上限。', tone: 'error' }); return }
          try {
            const bytes = new Uint8Array(await file.arrayBuffer())
            let binary = ''
            for (let offset = 0; offset < bytes.length; offset += 0x8000) {
              binary += String.fromCharCode.apply(null, bytes.subarray(offset, offset + 0x8000))
            }
            const base64 = btoa(binary)
            if (applicationId) {
              setBusy('upload-' + kind)
              try {
                const result = await api('/projects/' + projectId + '/docs/upload', {
                  method: 'POST',
                  body: { section: kind, name: file.name, contentBase64: base64, applicationId },
                })
                setNotice({ text: '已上传到知识库：' + result.doc.name, tone: 'ok' })
              } catch (error) {
                setNotice({ text: error.message, tone: 'error' })
              } finally {
                setBusy('')
              }
            } else {
              setUploadPick({ kind, file, base64 })
            }
          } catch (error) {
            setNotice({ text: error.message, tone: 'error' })
          }
        }
        input.click()
      }

      async function saveLink() {
        const url = String(linkDraft || '').trim()
        if (!url) { setNotice({ text: '链接不能为空。', tone: 'error' }); return }
        setBusy('link')
        try {
          await api('/projects/' + projectId + '/doc-links', {
            method: 'POST',
            body: { url, applicationId: applicationId || null, productIds: linkProducts },
          })
          setNotice({ text: '已登记设计规范来源链接，整理时供技能读取。', tone: 'ok' })
          setLinkDoc(null)
          setLinkDraft('')
          setLinkProducts([])
        } catch (error) {
          setNotice({ text: error.message, tone: 'error' })
        } finally {
          setBusy('')
        }
      }

      function sourceActions(doc) {
        const actions = []
        if (doc.kind === 'baseline' && applicationId) {
          actions.push({ key: 'functions', label: '上传功能清单' })
          actions.push({ key: 'manual', label: '上传操作手册' })
          actions.push({ key: 'spec', label: '上传需求规格说明书' })
        }
        if (doc.kind === 'design-spec') {
          actions.push({ key: 'design', label: '上传设计文档/截图' })
          actions.push({ key: 'link', label: '登记链接' })
        }
        return actions
      }

      const viewUrl = (kind) => '/previews/memory?projectId=' + encodeURIComponent(projectId)
        + '&kind=' + encodeURIComponent(kind)
        + (applicationId ? '&applicationId=' + encodeURIComponent(applicationId) : '')
      const columns = applicationId ? 'repeat(2, minmax(0, 1fr))' : 'repeat(3, minmax(0, 1fr))'
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: T.space.md } }, [
        notice ? h(Notice, { key: 'n', text: notice.text, tone: notice.tone, onClose: () => setNotice(null) }) : null,
        data.error ? h(Notice, { key: 'e', text: data.error, tone: 'error' }) : null,
        followup
          ? h('div', { key: 'fu', style: Object.assign({}, card, { padding: '10px 14px', display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', borderLeft: '3px solid ' + C.warn }) }, [
              h('span', { key: 't', style: { flex: 1, fontSize: 13 } }, followup + ' 仍待整理。'),
              h(Btn, { key: 'go', small: true, tone: 'primary', busy: busy === 'refresh', onClick: refreshMemory }, '继续整理'),
              h(Btn, { key: 'x', small: true, onClick: () => setFollowup('') }, '关闭'),
            ])
          : null,
        h('div', { key: 'head', style: Object.assign({}, card, { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }) }, [
          h('strong', { key: 't', style: { fontSize: T.font.sub } }, applicationId ? '产品记忆' : '项目记忆'),
          h('span', { key: 's', style: { flex: 1, fontSize: T.font.meta, color: C.sub } },
            applicationId
              ? '产品基线 · 设计规范；未单独生成时沿用项目级兜底，分析时优先读取产品记忆。'
              : '项目画像 · 产品基线 · 设计规范，需求分析与迭代管理时由助手按索引读取。'),
          h(Btn, { key: 'r', small: true, busy: busy === 'refresh', onClick: refreshMemory }, '立即整理'),
        ]),
        h('div', { key: 'facts', style: Object.assign({}, card, { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', padding: '10px 14px' }) }, [
          h('strong', { key: 't', style: { fontSize: T.font.sub } }, '记忆事实'),
          h('span', { key: 's', style: { flex: 1, fontSize: T.font.meta, color: C.sub } },
            '会话提取的候选事实在此确认；采纳后写入事实文档机器区，人工区永远保留。'
            + (factDoc && factDoc.counts ? '已确认 ' + factDoc.counts.confirmed + ' 条' + (factDoc.doc ? ' · 文档 V' + factDoc.doc.version + ' · ' + fmtShort(factDoc.doc.updatedAt) : '') : '')),
          h(Btn, {
            key: 'doc', small: true, disabled: !(factDoc && factDoc.doc),
            onClick: () => openPreview('/previews/memory?projectId=' + encodeURIComponent(projectId) + '&kind=facts' + (applicationId ? '&applicationId=' + encodeURIComponent(applicationId) : '')),
          }, '查看事实文档'),
          h(Btn, { key: 'c', small: true, disabled: conflictGroups.length === 0, onClick: () => setFactsModal('conflicts') }, '冲突（' + conflictGroups.length + '）'),
          h(Btn, { key: 'tray', small: true, tone: 'primary', disabled: proposedFacts.length === 0, onClick: () => setFactsModal('tray') }, '待确认事实（' + proposedFacts.length + '）'),
          h(Btn, {
            key: 'manual', small: true, busy: importManualBusy,
            disabled: !(factDoc && factDoc.doc),
            title: '把事实文档人工区的内容导入为候选事实',
            onClick: importManualFacts,
          }, '导入人工区'),
          h(Btn, { key: 'check', small: true, title: '核对已确认事实与产品功能索引', onClick: () => setFactsModal('consistency') }, '一致性检查'),
        ]),
        factDoc && factDoc.externallyModified
          ? h('div', { key: 'ext', style: Object.assign({}, card, { padding: '10px 14px', display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', borderLeft: '3px solid ' + C.warn }) }, [
              h('span', { key: 't', style: { flex: 1, fontSize: 13 } }, '事实文档在系统外被修改，未覆盖；可把外部内容导入为候选事实再确认。'),
              h(Btn, { key: 'imp', small: true, tone: 'primary', busy: importBusy, onClick: importExternalFacts }, '导入为候选事实'),
            ])
          : null,
        h('div', { key: 'rows', style: { display: 'grid', gridTemplateColumns: columns, gap: T.space.md, alignItems: 'stretch' } },
          docs.map((doc) => {
            const contract = MEMORY_CONTRACTS[doc.kind] || {}
            const desc = applicationId ? (contract.product || '') : (contract.project || '')
            const actions = sourceActions(doc)
            const pending = pendingByKind[doc.kind] || 0
            const clickable = doc.status !== 'missing' && Boolean(doc.relPath)
            return h('div', {
              key: doc.kind,
              onClick: clickable ? () => openPreview(viewUrl(doc.kind)) : undefined,
              style: Object.assign({}, card, {
                padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0,
                ...(clickable ? { cursor: 'pointer' } : {}),
              }),
            }, [
              h('div', { key: 'r1', style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } }, [
                h('strong', { key: 'k', style: { fontSize: 13, color: C.text } }, doc.label),
                h(Chip, { key: 'st', tone: MEMORY_STATUS_TONE(doc.status) }, MEMORY_STATUS_LABEL[doc.status] || doc.status),
                doc.fallback ? h(Chip, { key: 'fb', tone: C.warn }, '沿用项目级兜底') : null,
              ]),
              h('div', { key: 'v', style: { fontSize: 11, color: C.sub } },
                doc.version
                  ? 'V' + doc.version + ' · 更新于 ' + fmtShort(doc.updatedAt || doc.confirmedAt)
                  : '尚未生成'),
              h('div', { key: 'd', style: { fontSize: 12, color: C.sub, lineHeight: 1.6, flex: 1 } }, desc),
              doc.status === 'missing' && doc.materials
                ? h('div', { key: 'mat', style: { fontSize: 12, color: C.brand, lineHeight: 1.6, flex: 1 } },
                    '已上传 ' + doc.materials + ' 份材料，点「立即整理」生成提案')
                : null,
              h('div', { key: 'ops', style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }, onClick: (event) => event.stopPropagation() }, [
                h(Btn, { key: 'mat', small: true, onClick: () => setMaterialsDoc(doc.kind) }, '查看材料（' + (doc.materials || 0) + '）'),
                doc.status !== 'missing' && doc.relPath
                  ? h(Btn, { key: 'view', small: true, onClick: () => setMemView({ kind: doc.kind, label: doc.label, mode: 'view' }) }, '查看详情')
                  : null,
                doc.status !== 'missing' && doc.relPath
                  ? h(Btn, { key: 'edit', small: true, onClick: () => setMemView({ kind: doc.kind, label: doc.label, mode: 'edit' }) }, '编辑')
                  : null,
                h(Btn, {
                  key: 'cf', small: true, disabled: pending === 0,
                  onClick: () => setConfirmDoc(doc.kind),
                }, '待确认记忆（' + pending + '）'),
              ]),
              actions.length
                ? h('div', { key: 'src', style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }, onClick: (event) => event.stopPropagation() }, [
                    h('span', { key: 'hint', style: { fontSize: 11, color: C.sub, flexBasis: '100%' } },
                      '补充来源（上传材料存入知识库，整理时由 ' + contract.skill + ' 技能读取）：'),
                    actions.map((action) => action.key === 'link'
                      ? h(Btn, { key: action.key, small: true, busy: busy === 'link', onClick: () => { setLinkDoc(doc.kind); setLinkDraft(''); setLinkProducts(applicationId ? [applicationId] : []) } }, action.label)
                      : h(Btn, { key: action.key, small: true, busy: busy === 'upload-' + action.key, onClick: () => pickUpload(action.key) }, action.label)),
                  ])
                : null,
              linkDoc === doc.kind
                ? h('div', { key: 'lk', style: { display: 'flex', flexDirection: 'column', gap: 6 }, onClick: (event) => event.stopPropagation() }, [
                    h('input', {
                      key: 'i', value: linkDraft, placeholder: 'https:// 设计规范文档或页面地址',
                      onChange: (event) => setLinkDraft(event.target.value),
                      style: { width: '100%', padding: '6px 10px', border: '1px solid ' + C.border, borderRadius: T.radius.box, background: C.layer1, color: C.text, fontSize: 12, boxSizing: 'border-box' },
                    }),
                    !applicationId && products.length
                      ? h('div', { key: 'pp', style: { display: 'flex', flexDirection: 'column', gap: 4 } }, [
                          h('span', { key: 'l', style: { fontSize: 11, color: C.sub } }, '关联产品（可多选，不选表示仅项目级）'),
                          h(ProductPickChips, { key: 'c', products, value: linkProducts, onChange: setLinkProducts }),
                        ])
                      : null,
                    h('div', { key: 'b', style: { display: 'flex', gap: 6 } }, [
                      h(Btn, { key: 's', small: true, tone: 'primary', busy: busy === 'link', onClick: saveLink }, '保存'),
                      h(Btn, { key: 'c', small: true, onClick: () => setLinkDoc(null) }, '取消'),
                    ]),
                  ])
                : null,
            ])
          })),
        uploadPick
          ? h(UploadPickModal, {
              key: 'up', projectId, pick: uploadPick, products,
              onClose: () => setUploadPick(null),
              onUploaded: (doc) => {
                setUploadPick(null)
                setNotice({ text: '已上传到知识库：' + doc.name, tone: 'ok' })
              },
            })
          : null,
        confirmDoc
          ? h(ConfirmMemoryModal, {
              key: 'cf', projectId, applicationId, kind: confirmDoc,
              label: ((docs.find((doc) => doc.kind === confirmDoc) || {}).label || confirmDoc),
              items: proposals,
              onReload: () => { proposalApi.reload(); data.reload(); checkFollowup() },
              onClose: () => setConfirmDoc(null),
            })
          : null,
        memView
          ? h(MemoryDocModal, {
              key: 'mv', projectId, applicationId, kind: memView.kind, label: memView.label,
              startMode: memView.mode,
              onSaved: () => { data.reload() },
              onClose: () => setMemView(null),
            })
          : null,
        materialsDoc
          ? h(MemoryMaterialsModal, {
              key: 'mm', projectId, applicationId, kind: materialsDoc,
              label: ((docs.find((doc) => doc.kind === materialsDoc) || {}).label || materialsDoc),
              onClose: () => setMaterialsDoc(null),
            })
          : null,
        factsModal === 'tray'
          ? h(FactTrayModal, { key: 'ft', projectId, applicationId, onReload: reloadFacts, onClose: () => setFactsModal(null) })
          : null,
        factsModal === 'conflicts'
          ? h(FactConflictsModal, { key: 'fc', projectId, applicationId, onReload: reloadFacts, onClose: () => setFactsModal(null) })
          : null,
        factsModal === 'consistency'
          ? h(FactConsistencyModal, { key: 'fk', projectId, onReload: reloadFacts, onClose: () => setFactsModal(null) })
          : null,
      ])
    }

    /** 新建/编辑产品弹框：产品名称、类型、简介。 */
    function NewProductModal({ projectId, typeOptions, application, onClose, onSaved }) {
      const [draft, setDraft] = useState({
        name: application ? (application.name || '') : '',
        type: application ? (application.type || '') : '',
        description: application ? (application.description || '') : '',
      })
      const [busy, setBusy] = useState('')
      const [error, setError] = useState(null)
      const fieldStyle = { width: '100%', padding: '7px 10px', border: '1px solid ' + C.border, borderRadius: T.radius.box, background: C.layer1, color: C.text, fontSize: 13, marginBottom: 10, boxSizing: 'border-box' }
      async function save() {
        const clean = String(draft.name || '').trim()
        if (!clean) { setError('产品名称不能为空。'); return }
        setBusy('save')
        setError(null)
        try {
          const saved = application
            ? await api('/applications/' + application.id, {
                method: 'PATCH',
                body: { name: clean, type: draft.type, description: draft.description },
              })
            : await api('/projects/' + projectId + '/applications', {
                method: 'POST',
                body: { name: clean, type: draft.type, description: draft.description },
              })
          onSaved(saved.application)
        } catch (err) {
          setError(err.message)
        } finally {
          setBusy('')
        }
      }
      return h(Modal, {
        title: application ? '编辑产品' : '新建产品',
        onClose,
        footer: h(Btn, { key: 'c', small: true, tone: 'primary', busy: busy === 'save', onClick: save }, application ? '保存' : '创建'),
      }, [
        error ? h(Notice, { key: 'e', text: error, tone: 'error' }) : null,
        h('label', { key: 'ln', style: { display: 'block', fontSize: 12, color: C.sub, marginBottom: 4 } },
          application ? '产品名称 *' : '产品名称 *（编号自动分配）'),
        h('input', {
          key: 'n', value: draft.name, placeholder: '例如：收银对账中心',
          onChange: (event) => setDraft((prev) => ({ ...prev, name: event.target.value })),
          style: fieldStyle,
        }),
        h('label', { key: 'lt', style: { display: 'block', fontSize: 12, color: C.sub, marginBottom: 4 } }, '类型'),
        h('select', {
          key: 't', value: draft.type,
          onChange: (event) => setDraft((prev) => ({ ...prev, type: event.target.value })),
          style: fieldStyle,
        }, [h('option', { key: '', value: '' }, '类型（可选）')]
          .concat(typeOptions.map((item) => h('option', { key: item.value, value: item.value }, item.label)))),
        h('label', { key: 'ld', style: { display: 'block', fontSize: 12, color: C.sub, marginBottom: 4 } }, '简介'),
        h('textarea', {
          key: 'd', rows: 3, value: draft.description, placeholder: '一句话说明这个产品做什么',
          onChange: (event) => setDraft((prev) => ({ ...prev, description: event.target.value })),
          style: Object.assign({ resize: 'vertical', marginBottom: 0 }, fieldStyle),
        }),
      ])
    }

    /** 设置 → 项目记忆：项目记忆区 + 产品记忆区（产品清单与详情）。 */
    function ProjectMemoryPanel({ projectId }) {
      const list = useApi(projectId ? '/projects/' + projectId + '/applications' : '')
      const [selected, setSelected] = useState('')
      const [showNew, setShowNew] = useState(false)
      const [editTarget, setEditTarget] = useState(null)
      const [notice, setNotice] = useState(null)
      const canManage = actRole === 'pm' || actRole === 'admin'
      const applications = (list.data && list.data.applications) || []
      const typeOptions = (list.data && list.data.types) || []
      const current = applications.find((item) => item.id === selected) || null
      const typeLabel = (value) => (typeOptions.find((item) => item.value === value) || {}).label || '未设置类型'

      function selectRow(app) {
        setSelected(app.id)
      }

      function summary(entry, kind) {
        const docs = entry && entry.docs ? entry.docs[kind] : null
        return docs ? docs.count + ' 个文件' + (docs.lastUpdated ? ' · ' + String(docs.lastUpdated).slice(0, 10) : '') : '—'
      }

      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: T.space.md } }, [
        notice ? h(Notice, { key: 'n', text: notice.text, tone: notice.tone, onClose: () => setNotice(null) }) : null,
        h('div', { key: 'intro', style: Object.assign({}, card) }, [
          h('div', { key: 't', style: { display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' } }, [
            h('strong', { key: 'n', style: { fontSize: T.font.sub } }, '项目记忆'),
            h('span', { key: 'd', style: { fontSize: T.font.meta, color: C.sub } }, '为需求分析与迭代管理提供必要记忆'),
          ]),
          h('div', { key: 'h', style: { fontSize: T.font.meta, color: C.sub, marginTop: 6, lineHeight: 1.6 } },
            '项目记忆由项目画像、产品基线与设计规范构成，每个产品的产品基线与设计规范构成产品记忆。记忆由技能生成提案，确认后才保存为正式版本；正文以 Markdown 存放在工作区，可在本页直接预览。'),
        ]),
        h(MemoryPanel, { key: 'project-memory', projectId, applicationId: null }),
        h('div', { key: 'pm-head', style: { display: 'flex', alignItems: 'center', gap: 8 } }, [
          h('strong', { key: 't', style: { fontSize: T.font.sub } }, '产品记忆'),
          h('span', { key: 's', style: { flex: 1, fontSize: T.font.meta, color: C.sub } }, '选择产品查看其产品基线与设计规范；上传的材料统一存放到知识库。'),
          canManage ? h(Btn, { key: 'n', small: true, tone: 'primary', onClick: () => setShowNew(true) }, '新建产品') : null,
        ]),
        applications.length
          ? h('div', { key: 'body', style: { display: 'grid', gridTemplateColumns: '260px minmax(0, 1fr)', gap: T.space.md } }, [
              h('div', { key: 'list', style: { display: 'flex', flexDirection: 'column', gap: 6 } },
                applications.map((app) => h('div', {
                  key: app.id,
                  onClick: () => selectRow(app),
                  style: Object.assign({}, card, {
                    padding: '10px 12px', cursor: 'pointer',
                    borderColor: selected === app.id ? C.brand : C.border,
                  }),
                }, [
                  h('div', { key: 'r1', style: { display: 'flex', alignItems: 'center', gap: 6 } }, [
                    h('div', { key: 't', style: { fontSize: 13, fontWeight: 600, color: C.text, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, app.name),
                    canManage
                      ? h(Btn, {
                          key: 'e', small: true,
                          onClick: (event) => { event.stopPropagation(); setEditTarget(app) },
                        }, '编辑')
                      : null,
                  ]),
                  h('div', { key: 's', style: { fontSize: 11, color: C.sub, margin: '2px 0 4px' } },
                    app.code + (app.typeLabel ? ' · ' + app.typeLabel : '') + (app.status === 'disabled' ? ' · 已停用' : '')),
                  h('div', { key: 'd', style: { fontSize: 11, color: C.sub } }, '基线 ' + summary(app, 'baseline')),
                  h('div', { key: 'g', style: { fontSize: 11, color: C.sub } }, '规范 ' + summary(app, 'design')),
                ]))),
              current
                ? h('div', { key: 'detail', style: { display: 'flex', flexDirection: 'column', gap: T.space.md } }, [
                    h('div', { key: 'info', style: Object.assign({}, card) }, [
                      h('div', { key: 'head', style: { display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' } }, [
                        h('strong', { key: 'n', style: { fontSize: T.font.sub } }, current.name),
                        h('span', { key: 'c', style: { fontSize: T.font.meta, color: C.sub } }, current.code),
                        h(Chip, { key: 't', tone: C.idle }, typeLabel(current.type)),
                        h('span', { key: 'sp', style: { flex: 1 } }),
                        canManage
                          ? h(Btn, { key: 'e', small: true, onClick: () => setEditTarget(current) }, '编辑')
                          : null,
                      ]),
                      h('div', { key: 'd', style: { fontSize: 12, color: C.sub, marginTop: 6, whiteSpace: 'pre-wrap' } },
                        current.description || '暂无产品简介。'),
                    ]),
                    h(MemoryPanel, { key: 'memory', projectId, applicationId: current.id }),
                  ])
                : h('div', { key: 'pick', style: Object.assign({}, card, { display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: 220 }) },
                    h('div', { key: 'e', style: { textAlign: 'center', fontSize: 12, color: C.sub } },
                      '从左侧选择一个产品，查看它的产品基线与设计规范。')),
            ])
          : h(Empty, { key: 'empty', text: '还没有产品。点击「新建产品」登记第一个产品。' }),
        showNew
          ? h(NewProductModal, {
              key: 'new-modal', projectId, typeOptions, onClose: () => setShowNew(false),
              onSaved: (app) => {
                setShowNew(false)
                setSelected(app.id)
                setNotice({ text: '已创建产品 ' + app.code + '，并初始化产品记忆目录。', tone: 'ok' })
                list.reload()
              },
            })
          : null,
        editTarget
          ? h(NewProductModal, {
              key: 'edit-modal', projectId, typeOptions, application: editTarget,
              onClose: () => setEditTarget(null),
              onSaved: () => {
                setEditTarget(null)
                setNotice({ text: '产品信息已保存。', tone: 'ok' })
                list.reload()
              },
            })
          : null,
      ])
    }

    function VersionPanel() {
      const data = useApi('/version')
      const updateSettings = useApi('/settings/global/sections/update')
      const [checking, setChecking] = useState(false)
      const [remoteNotice, setRemoteNotice] = useState(null)
      const [configDraft, setConfigDraft] = useState(null)
      const [saving, setSaving] = useState(false)
      const [configNotice, setConfigNotice] = useState(null)
      if (!data.data) return data.error ? h(Notice, { text: data.error, tone: 'error' }) : h(Spinner)
      const info = data.data
      const remote = info.remote
      const configValues = configDraft || (updateSettings.data && updateSettings.data.values) || {}
      const stateLabel = { same: '已一致', outdated: '落后于远端', ahead: '领先远端', unknown: '无法判断' }
      const stateTone = { same: C.ok, outdated: C.warn, ahead: C.sub, unknown: C.idle }
      const statusLabel = { linked: '已链接本地源码', different: '已安装（与源码目录不同）', missing: '未在 DSH 中安装' }
      const statusTone = { linked: C.ok, different: C.warn, missing: C.err }

      async function checkRemote() {
        setChecking(true)
        setRemoteNotice(null)
        try {
          await api('/version?checkRemote=1')
          data.reload()
        } catch (error) {
          setRemoteNotice({ text: error.message, tone: 'error' })
        } finally {
          setChecking(false)
        }
      }
      function setConfig(key, value) {
        setConfigDraft(Object.assign({}, configValues, { [key]: value }))
      }
      async function saveConfig() {
        setSaving(true)
        setConfigNotice(null)
        try {
          await api('/settings/global', { method: 'PUT', body: { values: configValues } })
          setConfigDraft(null)
          setConfigNotice({ text: '已保存，下次远端检查将使用新地址。', tone: 'ok' })
          updateSettings.reload()
        } catch (error) {
          setConfigNotice({ text: error.message, tone: 'error' })
        } finally {
          setSaving(false)
        }
      }
      const remoteCard = h('div', { key: 'remote', style: card }, [
        h('div', { key: 'h', style: { display: 'flex', alignItems: 'center', gap: 8 } }, [
          h('strong', { key: 't', style: { fontSize: T.font.sub } }, '远端仓库比对'),
          h('span', { key: 'sp', style: { flex: 1 } }),
          h(Btn, { key: 'r', small: true, busy: checking, onClick: checkRemote }, '检查远端版本'),
        ]),
        h('div', { key: 'hint', style: { fontSize: T.font.meta, color: C.sub, margin: '6px 0 12px' } },
          '与 git 仓库上的插件版本号比对：仓库地址在下方「远端仓库配置」维护，检查结果缓存 5 分钟。'),
        remoteNotice ? h(Notice, { key: 'rn', text: remoteNotice.text, tone: remoteNotice.tone }) : null,
        !remote
          ? h('div', { key: 'none', style: { fontSize: T.font.small, color: C.sub } },
              '尚未检查远端仓库，点击右上角「检查远端版本」开始比对。')
          : !remote.ok
            ? h(Notice, { key: 'fail', text: '远端检查失败：' + remote.error, tone: 'error' })
            : h('div', { key: 'ok', style: { display: 'flex', flexDirection: 'column', gap: 10 } }, [
                h('div', { key: 'meta', style: { display: 'grid', gridTemplateColumns: '120px 1fr', gap: '4px 12px', fontSize: T.font.small } }, [
                  h('span', { key: 'a', style: { color: C.sub } }, '检查时间'),
                  h('span', { key: 'b' }, fmt(remote.checkedAt)),
                  h('span', { key: 'c', style: { color: C.sub } }, '仓库地址'),
                  h('code', { key: 'd', style: { fontSize: T.font.meta, wordBreak: 'break-all' } }, remote.url),
                  h('span', { key: 'e', style: { color: C.sub } }, '分支'),
                  h('span', { key: 'f' }, remote.branch),
                ]),
                remote.apiVersion && remote.apiVersion.remote > remote.apiVersion.local
                  ? h(Notice, {
                      key: 'av',
                      text: '远端接口契约已更新（v' + remote.apiVersion.remote + ' > 本地 v' + remote.apiVersion.local + '），旧版插件会提示「接口不存在」，请升级内核、Agent、工作台三个包。',
                      tone: 'warn',
                    })
                  : h('div', { key: 'av', style: { fontSize: T.font.small, color: C.sub } },
                      '接口契约：本地 v' + info.apiVersion + '，远端 v' + (remote.apiVersion ? remote.apiVersion.remote : '—')),
                remote.outdated
                  ? h(Notice, { key: 'out', text: '远端仓库有新版本，请在本机源码目录拉取更新后重启 DSH。', tone: 'warn' })
                  : null,
                h('table', { key: 'tbl', style: { width: '100%', borderCollapse: 'collapse' } }, [
                  h('thead', { key: 'th' }, h('tr', null, ['插件包', '本地', '远端', '状态'].map((text) =>
                    h('th', { key: text, style: { textAlign: 'left', fontWeight: 500, fontSize: T.font.meta, color: C.sub, padding: '8px 10px', borderBottom: '1px solid ' + C.border } }, text)))),
                  h('tbody', { key: 'tb' }, (remote.bundles || []).map((bundle) =>
                    h('tr', { key: bundle.name }, [
                      h('td', { key: 'n', style: { padding: '8px 10px', fontSize: T.font.small } }, bundle.name),
                      h('td', { key: 'l', style: { padding: '8px 10px', fontSize: T.font.small } }, bundle.localVersion || '—'),
                      h('td', { key: 'r', style: { padding: '8px 10px', fontSize: T.font.small } }, bundle.remoteVersion || '—'),
                      h('td', { key: 's', style: { padding: '8px 10px' } }, h(Chip, { tone: stateTone[bundle.state] || C.idle }, stateLabel[bundle.state] || bundle.state)),
                    ]))),
                ]),
              ]),
      ])

      const configCard = h('div', { key: 'config', style: card }, [
        h('strong', { key: 't', style: { fontSize: T.font.sub } }, '远端仓库配置'),
        h('div', { key: 'hint', style: { fontSize: T.font.meta, color: C.sub, margin: '6px 0 12px' } },
          '比对与更新的仓库来源，默认使用 GitHub 直连地址。全局配置仅管理员可修改。'),
        configNotice ? h(Notice, { key: 'cn', text: configNotice.text, tone: configNotice.tone }) : null,
        ['update.remoteUrl', 'update.remoteBranch'].map((key) =>
          h('div', { key, style: { display: 'flex', flexDirection: 'column', gap: 4, padding: '6px 0' } }, [
            h('div', { key: 'l', style: { fontSize: T.font.small, color: C.sub } }, key),
            h('input', {
              key: 'i', type: 'text', value: configValues[key] == null ? '' : String(configValues[key]),
              onChange: (event) => setConfig(key, event.target.value), style: inputCss,
            }),
          ])),
        h('div', { key: 'actions', style: { display: 'flex', gap: 8, marginTop: 8 } }, [
          h(Btn, { key: 's', primary: true, busy: saving, onClick: saveConfig }, '保存配置'),
          h(Btn, { key: 'r', onClick: () => { setConfigDraft(null); setConfigNotice(null); updateSettings.reload() } }, '重新读取'),
        ]),
      ])

      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: T.space.md } }, [
        h('div', { key: 'head', style: card }, [
          h('div', { key: 'h', style: { display: 'flex', alignItems: 'center', gap: 8 } }, [
            h('strong', { key: 't', style: { fontSize: T.font.sub } }, '版本与更新'),
            h('span', { key: 'sp', style: { flex: 1 } }),
            h(Btn, { key: 'r', small: true, onClick: () => data.reload() }, '重新检查'),
          ]),
          h('div', { key: 'hint', style: { fontSize: T.font.meta, color: C.sub, margin: '6px 0 12px' } },
            '只读检查：更新插件请在本机源码目录拉取新版本后重启 DSH；工作台不会自行下载或覆盖文件。'),
          info.pendingRestart
            ? h(Notice, { key: 'p', text: '检测到插件文件已在启动后被修改，请重启 DSH 使新版本生效。', tone: 'warn' })
            : h('div', { key: 'ok', style: { fontSize: T.font.meta, color: C.ok, marginBottom: 8 } }, '当前运行版本与磁盘文件一致。'),
          h('div', { key: 'kv', style: { display: 'grid', gridTemplateColumns: '120px 1fr', gap: '4px 12px', fontSize: T.font.small } }, [
            h('span', { key: 'a', style: { color: C.sub } }, '进程启动'),
            h('span', { key: 'b' }, fmt(info.startedAt)),
            h('span', { key: 'c', style: { color: C.sub } }, 'Node'),
            h('span', { key: 'd' }, info.node + ' · ' + info.platform),
            h('span', { key: 'e', style: { color: C.sub } }, '数据目录'),
            h('code', { key: 'f', style: { fontSize: T.font.meta, wordBreak: 'break-all' } }, info.dataDir),
            h('span', { key: 'g', style: { color: C.sub } }, '源码目录'),
            h('code', { key: 'h2', style: { fontSize: T.font.meta, wordBreak: 'break-all' } }, info.sourceRoot || '—'),
          ]),
        ]),
        remoteCard,
        configCard,
        h('div', { key: 'bundles', style: Object.assign({}, card, { padding: 0, overflowX: 'auto' }) },
          h('table', { style: { width: '100%', borderCollapse: 'collapse' } }, [
            h('thead', { key: 'h' }, h('tr', null, ['插件包', '版本', '入口更新时间', 'DSH 安装状态', '安装路径'].map((text) =>
              h('th', { key: text, style: { textAlign: 'left', fontWeight: 500, fontSize: T.font.meta, color: C.sub, padding: '10px', borderBottom: '1px solid ' + C.border } }, text)))),
            h('tbody', { key: 'b' }, (info.bundles || []).map((bundle) =>
              h('tr', { key: bundle.name }, [
                h('td', { key: 'n', style: { padding: '10px', fontSize: T.font.small } }, [
                  h('div', { key: 'a', style: { fontWeight: 500 } }, bundle.name),
                  h('div', { key: 'b', style: { fontSize: T.font.meta, color: C.sub } }, bundle.packageName || ''),
                ]),
                h('td', { key: 'v', style: { padding: '10px', fontSize: T.font.small } }, bundle.version || '—'),
                h('td', { key: 'm', style: { padding: '10px', fontSize: T.font.meta, color: C.sub } }, bundle.mtime ? fmt(bundle.mtime) : '—'),
                h('td', { key: 's', style: { padding: '10px' } }, h(Chip, { tone: statusTone[bundle.installedStatus] || C.idle }, statusLabel[bundle.installedStatus] || bundle.installedStatus)),
                h('td', { key: 'p', style: { padding: '10px', fontSize: T.font.meta, color: C.sub, wordBreak: 'break-all' } }, bundle.installedPath || '—'),
              ]))),
          ])),
      ])
    }

    const ABOUT_TABS = [
      { key: 'version', label: '版本与更新' },
      { key: 'outputs', label: '输出策略' },
      { key: 'statuses', label: '状态字典' },
      { key: 'danger', label: '危险操作' },
    ]

    function AboutPanel({ projectId, onSaved }) {
      const [tab, setTab] = useState('version')
      const panel = tab === 'version'
        ? h(VersionPanel, { key: 'v' })
        : h(SettingsValuesPanel, { key: tab, projectId, section: tab, onSaved })
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: T.space.md } }, [
        h('div', { key: 'about', style: card }, [
          h('div', { key: 't', style: { display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' } }, [
            h('strong', { key: 'n', style: { fontSize: T.font.sub } }, '关于 PmDesk'),
            h('span', { key: 'd', style: { fontSize: T.font.meta, color: C.sub } }, '需求、迭代与产物的项目支持工作台'),
          ]),
          h('div', { key: 'h', style: { fontSize: T.font.meta, color: C.sub, marginTop: 6, lineHeight: 1.6 } },
            '运行版本、输出策略、状态字典和危险操作集中在这里。危险操作需要在本页输入「确认」才会写入。'),
        ]),
        h(SegmentedTabs, { key: 'tabs', items: ABOUT_TABS, value: tab, onChange: setTab }),
        panel,
      ])
    }

    /** 用户级记忆：跨项目的偏好与术语，仅当前用户可见；可确认、删除与导出。 */
    function UserMemoryPanel() {
      const data = useApi('/memory/user')
      const [busy, setBusy] = useState('')
      const [error, setError] = useState(null)
      const [historyId, setHistoryId] = useState(null)
      const items = (data.data && data.data.facts && data.data.facts.items) || []
      const proposed = items.filter((item) => item.status === 'proposed')
      const confirmed = items.filter((item) => item.status === 'confirmed')

      async function decide(ids, decision) {
        if (!ids.length) return
        setBusy('decide')
        setError(null)
        try {
          await api('/memory/user/decide', { method: 'POST', body: { ids, decision } })
          data.reload()
        } catch (err) {
          setError(err.message)
        } finally {
          setBusy('')
        }
      }

      async function remove(id) {
        setBusy('remove-' + id)
        setError(null)
        try {
          await api('/memory/user/' + id, { method: 'DELETE' })
          data.reload()
        } catch (err) {
          setError(err.message)
        } finally {
          setBusy('')
        }
      }

      async function exportMem(format) {
        setBusy('export')
        setError(null)
        try {
          const result = await api('/memory/user/export?format=' + format)
          const blob = new Blob([result.content], { type: format === 'md' ? 'text/markdown' : 'application/json' })
          const url = URL.createObjectURL(blob)
          const anchor = document.createElement('a')
          anchor.href = url
          anchor.download = '用户级记忆.' + (format === 'md' ? 'md' : 'json')
          document.body.appendChild(anchor)
          anchor.click()
          anchor.remove()
          URL.revokeObjectURL(url)
        } catch (err) {
          setError(err.message)
        } finally {
          setBusy('')
        }
      }

      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: T.space.md } }, [
        error ? h(Notice, { key: 'e', text: error, tone: 'error', onClose: () => setError(null) }) : null,
        h('div', { key: 'head', style: Object.assign({}, card, { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }) }, [
          h('strong', { key: 't', style: { fontSize: T.font.sub, flex: 1 } }, '用户级记忆'),
          h(Btn, { key: 'ej', small: true, busy: busy === 'export', onClick: () => exportMem('json') }, '导出 JSON'),
          h(Btn, { key: 'em', small: true, busy: busy === 'export', onClick: () => exportMem('md') }, '导出 Markdown'),
        ]),
        h('div', { key: 'hint', style: { fontSize: 12, color: C.sub, lineHeight: 1.6 } },
          '跨项目的工作偏好与通用术语：仅当前用户可见，不包含任何项目级或产品级内容；删除后停止在后续会话中引用。'),
        proposed.length
          ? h('div', { key: 'p', style: Object.assign({}, card, { display: 'flex', flexDirection: 'column', gap: 8 }) }, [
              h('strong', { key: 't', style: { fontSize: 13 } }, '待确认（' + proposed.length + '）'),
              proposed.map((item) => h('div', { key: item.id, style: { border: '1px solid ' + C.border, borderRadius: T.radius.box, padding: '10px 12px', background: C.layer1 } }, [
                h('div', { key: 's', style: { fontSize: 12, lineHeight: 1.6 } }, item.statement),
                h('div', { key: 'ops', style: { display: 'flex', alignItems: 'center', gap: 8, marginTop: 6 } }, [
                  h(Chip, { key: 'k', tone: C.brand }, item.kindLabel || item.kind),
                  h(FactSourceLine, { key: 'src', source: item.source }),
                  h('span', { key: 'sp', style: { flex: 1 } }),
                  h(Btn, { key: 'r', small: true, busy: busy === 'decide', onClick: () => decide([item.id], 'reject') }, '拒绝'),
                  h(Btn, { key: 'a', small: true, tone: 'primary', busy: busy === 'decide', onClick: () => decide([item.id], 'adopt') }, '采纳'),
                ]),
              ])),
            ])
          : null,
        confirmed.length
          ? h('div', { key: 'c', style: Object.assign({}, card, { display: 'flex', flexDirection: 'column', gap: 8 }) }, [
              h('strong', { key: 't', style: { fontSize: 13 } }, '已确认（' + confirmed.length + '）'),
              confirmed.map((item) => h('div', { key: item.id, style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } }, [
                h('span', { key: 's', style: { flex: 1, fontSize: 12, lineHeight: 1.6, minWidth: 0 } }, item.statement),
                h(FactSourceLine, { key: 'src', source: item.source }),
                h(Btn, { key: 'h', small: true, onClick: () => setHistoryId(item.id) }, '历史'),
                h(Btn, { key: 'd', small: true, busy: busy === 'remove-' + item.id, onClick: () => remove(item.id) }, '删除'),
              ])),
            ])
          : h(Empty, { key: 'nc', text: '还没有已确认的用户级记忆。' }),
        historyId
          ? h(FactHistoryModal, {
              key: 'fh',
              path: '/memory/user/' + encodeURIComponent(historyId) + '/history',
              onClose: () => setHistoryId(null),
            })
          : null,
      ])
    }

    /** 组织记忆：显式发布 + 双人审批（产品经理发起、管理员审批）；个人记忆绝不自动升级。 */
    function OrgMemoryPanel() {
      const factsApi = useApi('/memory/org')
      const publishesApi = useApi('/memory/org/publishes?status=proposed&limit=100')
      const suggestionsApi = useApi('/memory/org/suggestions')
      const mineApi = useApi('/memory/user')
      const [busy, setBusy] = useState('')
      const [notice, setNotice] = useState(null)
      const [picked, setPicked] = useState({})
      const [note, setNote] = useState('')
      const [rejecting, setRejecting] = useState(null)
      const [rejectReason, setRejectReason] = useState('')
      const canManage = actRole === 'pm' || actRole === 'admin'
      const isAdmin = actRole === 'admin'
      const orgFacts = (factsApi.data && factsApi.data.facts) || []
      const publishes = (publishesApi.data && publishesApi.data.items) || []
      const proposed = publishes.filter((item) => item.status === 'proposed')
      const suggestions = (suggestionsApi.data && suggestionsApi.data.suggestions) || []
      const mine = ((mineApi.data && mineApi.data.facts && mineApi.data.facts.items) || []).filter((item) => item.status === 'confirmed')

      function reload() {
        factsApi.reload()
        publishesApi.reload()
        suggestionsApi.reload()
        mineApi.reload()
      }

      async function publish(ids, publishNote) {
        if (!ids.length) return
        setBusy('publish')
        setNotice(null)
        try {
          const result = await api('/memory/org/publish', { method: 'POST', body: { factIds: ids, note: publishNote } })
          setPicked({})
          setNote('')
          const skippedText = (result.skipped || []).map((item) => item.reason).join('；')
          setNotice({
            text: '已提交 ' + result.published + ' 条，等待管理员审批' + (skippedText ? '；跳过：' + skippedText : '。'),
            tone: result.published ? 'ok' : 'warn',
          })
          reload()
        } catch (err) {
          setNotice({ text: err.message, tone: 'error' })
        } finally {
          setBusy('')
        }
      }

      async function decide(row, decision) {
        setBusy('decide-' + row.id)
        setNotice(null)
        try {
          await api('/memory/org/publishes/' + row.id + '/decide', {
            method: 'POST',
            body: { decision, reason: decision === 'reject' ? String(rejectReason).trim() : '' },
          })
          setRejecting(null)
          setRejectReason('')
          reload()
        } catch (err) {
          setNotice({ text: err.message, tone: 'error' })
        } finally {
          setBusy('')
        }
      }

      async function withdraw(row) {
        setBusy('withdraw-' + row.id)
        setNotice(null)
        try {
          await api('/memory/org/withdraw', { method: 'POST', body: { ids: [row.id] } })
          reload()
        } catch (err) {
          setNotice({ text: err.message, tone: 'error' })
        } finally {
          setBusy('')
        }
      }

      function togglePicked(id) {
        setPicked((prev) => Object.assign({}, prev, { [id]: !prev[id] }))
      }

      const pickedIds = Object.keys(picked).filter((id) => picked[id])
      const roleLabel = { pm: '产品经理', admin: '组织管理员', tech: '技术负责人', test: '测试负责人', implement: '实施负责人', developer: '研发人员' }
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: T.space.md } }, [
        notice ? h(Notice, { key: 'n', text: notice.text, tone: notice.tone, onClose: () => setNotice(null) }) : null,
        h('div', { key: 'intro', style: Object.assign({}, card) }, [
          h('div', { key: 't', style: { display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' } }, [
            h('strong', { key: 'n', style: { fontSize: T.font.sub } }, '组织记忆'),
            h('span', { key: 'd', style: { fontSize: T.font.meta, color: C.sub } }, '跨项目共享的组织或团队级规范'),
          ]),
          h('div', { key: 'h', style: { fontSize: T.font.meta, color: C.sub, marginTop: 6, lineHeight: 1.6 } },
            '组织记忆必须显式发布：产品经理从已确认事实中发起，组织管理员审批后对授权成员可见。个人记忆不会自动升级为组织记忆，系统只提示可发布。'),
        ]),
        canManage
          ? h('div', { key: 'publish', style: Object.assign({}, card, { display: 'flex', flexDirection: 'column', gap: 10 }) }, [
              h('strong', { key: 't', style: { fontSize: 13 } }, '发起发布'),
              suggestions.length
                ? h('div', { key: 'sug', style: { display: 'flex', flexDirection: 'column', gap: 6 } }, [
                    h('span', { key: 'l', style: { fontSize: 11, color: C.sub } }, '相似的个人记忆（建议发布）'),
                    suggestions.map((group) => h('div', {
                      key: group.subject,
                      style: { border: '1px solid ' + C.border, borderRadius: T.radius.box, padding: '8px 10px', background: C.layer1, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
                    }, [
                      h('span', { key: 's', style: { flex: 1, fontSize: 12, minWidth: 0 } },
                        group.subject + ' ' + group.predicate + ' · ' + group.count + ' 条相似陈述'),
                      h(Btn, {
                        key: 'p', small: true, tone: 'primary', busy: busy === 'publish',
                        onClick: () => publish(group.items.map((item) => item.id), ''),
                      }, '发布该组'),
                    ])),
                  ])
                : null,
              mine.length
                ? h('div', { key: 'mine', style: { display: 'flex', flexDirection: 'column', gap: 6 } }, [
                    h('span', { key: 'l', style: { fontSize: 11, color: C.sub } }, '从我的已确认事实中选择'),
                    mine.slice(0, 30).map((item) => h('label', {
                      key: item.id,
                      style: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: 'pointer' },
                    }, [
                      h('input', {
                        key: 'c', type: 'checkbox', checked: Boolean(picked[item.id]),
                        onChange: () => togglePicked(item.id),
                      }),
                      h('span', { key: 's', style: { flex: 1, minWidth: 0 } }, item.statement),
                      h(Chip, { key: 'k', tone: C.brand }, item.kindLabel || item.kind),
                    ])),
                    h('input', {
                      key: 'note', value: note, placeholder: '发布说明（可选，如适用范围）',
                      onChange: (event) => setNote(event.target.value),
                      style: { width: '100%', padding: '6px 10px', border: '1px solid ' + C.border, borderRadius: T.radius.box, background: C.layer1, color: C.text, fontSize: 12, boxSizing: 'border-box' },
                    }),
                    h('div', { key: 'b' }, [
                      h(Btn, {
                        key: 'p', small: true, tone: 'primary', disabled: pickedIds.length === 0,
                        busy: busy === 'publish',
                        onClick: () => publish(pickedIds, String(note).trim()),
                      }, '发布所选（' + pickedIds.length + '）'),
                    ]),
                  ])
                : h('div', { key: 'nm', style: { fontSize: 12, color: C.sub } }, '还没有可发布的已确认事实。'),
            ])
          : null,
        canManage && proposed.length
          ? h('div', { key: 'pending', style: Object.assign({}, card, { display: 'flex', flexDirection: 'column', gap: 8 }) }, [
              h('strong', { key: 't', style: { fontSize: 13 } }, '待审批（' + proposed.length + '）'),
              proposed.map((row) => h('div', {
                key: row.id,
                style: { border: '1px solid ' + C.warn, borderRadius: T.radius.box, padding: '8px 10px', background: C.layer1, display: 'flex', flexDirection: 'column', gap: 6 },
              }, [
                h('div', { key: 's', style: { fontSize: 12, lineHeight: 1.6, minWidth: 0, overflowWrap: 'anywhere' } }, row.statement),
                h('div', { key: 'm', style: { fontSize: 11, color: C.sub } },
                  (roleLabel[row.publishedByRole] || row.publishedByRole || '—') + ' 发起 · ' + fmt(row.createdAt) + (row.note ? ' · ' + row.note : '')),
                isAdmin
                  ? rejecting === row.id
                    ? h('div', { key: 'rj', style: { display: 'flex', flexDirection: 'column', gap: 6 } }, [
                        h('input', {
                          key: 'i', value: rejectReason, placeholder: '驳回原因',
                          onChange: (event) => setRejectReason(event.target.value),
                          style: { width: '100%', padding: '6px 10px', border: '1px solid ' + C.border, borderRadius: T.radius.box, background: C.layer1, color: C.text, fontSize: 12, boxSizing: 'border-box' },
                        }),
                        h('div', { key: 'b', style: { display: 'flex', gap: 6 } }, [
                          h(Btn, { key: 'ok', small: true, busy: busy === 'decide-' + row.id, onClick: () => decide(row, 'reject') }, '确认驳回'),
                          h(Btn, { key: 'x', small: true, onClick: () => setRejecting(null) }, '取消'),
                        ]),
                      ])
                    : h('div', { key: 'ops', style: { display: 'flex', gap: 6, flexWrap: 'wrap' } }, [
                        h(Btn, { key: 'a', small: true, tone: 'primary', busy: busy === 'decide-' + row.id, onClick: () => decide(row, 'approve') }, '审批通过'),
                        h(Btn, { key: 'r', small: true, onClick: () => { setRejecting(row.id); setRejectReason('') } }, '驳回'),
                        h(Btn, { key: 'w', small: true, busy: busy === 'withdraw-' + row.id, onClick: () => withdraw(row) }, '撤回'),
                      ])
                  : h('span', { key: 'w', style: { fontSize: 11, color: C.sub } }, '等待组织管理员审批'),
              ])),
            ])
          : null,
        h('div', { key: 'org', style: Object.assign({}, card, { display: 'flex', flexDirection: 'column', gap: 8 }) }, [
          h('strong', { key: 't', style: { fontSize: 13 } }, '已发布组织记忆（' + orgFacts.length + '）'),
          factsApi.error
            ? h(Notice, { key: 'e', text: factsApi.error, tone: 'error' })
            : orgFacts.length
              ? orgFacts.map((row) => h('div', {
                  key: row.id,
                  style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', padding: '6px 0', borderBottom: '1px solid ' + C.border },
                }, [
                  h('span', { key: 's', style: { flex: 1, fontSize: 12, lineHeight: 1.6, minWidth: 0 } }, row.statement),
                  h('span', { key: 'd', style: { fontSize: 11, color: C.sub } }, row.decidedAt ? fmt(row.decidedAt) : ''),
                  isAdmin
                    ? h(Btn, { key: 'w', small: true, busy: busy === 'withdraw-' + row.id, onClick: () => withdraw(row) }, '撤回')
                    : null,
                ]))
              : h(Empty, { key: 'ne', text: '还没有已发布的组织记忆。' }),
        ]),
      ])
    }

    function SettingsHome({ projectId, onRefresh }) {
      const [tab, setTab] = useState('project')
      const tabs = [
        { key: 'project', label: '项目信息' },
        { key: 'people', label: '人员与角色' },
        { key: 'apps', label: '项目记忆' },
        { key: 'user-memory', label: '用户记忆' },
        { key: 'org-memory', label: '组织记忆' },
        { key: 'skills', label: '技能管理' },
        { key: 'model', label: '模型与凭据' },
        { key: 'audit', label: '审计' },
        { key: 'about', label: '关于 PmDesk' },
      ]
      const panel = tab === 'project'
        ? h(ProjectInfoPanel, { key: 'p', projectId, onSaved: onRefresh })
        : tab === 'apps'
          ? h(ProjectMemoryPanel, { key: 'apps', projectId })
        : tab === 'user-memory'
          ? h(UserMemoryPanel, { key: 'um' })
        : tab === 'org-memory'
          ? h(OrgMemoryPanel, { key: 'org' })
        : tab === 'skills'
          ? h(SkillsPanel, { key: 's', projectId })
          : tab === 'about'
            ? h(AboutPanel, { key: 'about', projectId, onSaved: onRefresh })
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
      const [confirmText, setConfirmText] = useState('')
      const values = draft || (data.data && data.data.values) || {}
      function set(key, value) {
        setDraft(Object.assign({}, values, { [key]: value }))
      }
      async function save() {
        setBusy('save')
        setNotice(null)
        try {
          if (section === 'danger' && confirmText.trim() !== '确认') {
            setNotice({ text: '危险操作需要先在下方输入「确认」再保存', tone: 'warn' })
            return
          }
          await api('/settings/' + scope, {
            method: 'PUT',
            body: { values, confirm: section === 'danger' ? confirmText.trim() : undefined },
          })
          setDraft(null)
          setConfirmText('')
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
        section === 'danger'
          ? h('div', { key: 'confirm', style: Object.assign({}, card, { display: 'flex', flexDirection: 'column', gap: 6 }) }, [
              h('div', { key: 'l', style: { fontSize: T.font.small, color: C.warn } }, '危险操作：保存前请在下方输入「确认」，写入后会记入审计。'),
              h('input', {
                key: 'i', value: confirmText, placeholder: '输入「确认」',
                onChange: (event) => setConfirmText(event.target.value),
                style: Object.assign({ maxWidth: 220 }, inputCss),
              }),
            ])
          : null,
        h('div', { key: 'actions', style: { display: 'flex', gap: 8 } }, [
          h(Btn, { key: 's', primary: true, busy: busy === 'save', disabled: section === 'danger' && confirmText.trim() !== '确认', onClick: save }, '保存设置'),
          h(Btn, { key: 'r', onClick: () => { setDraft(null); setConfirmText(''); data.reload() } }, '重新读取'),
        ]),
        h('div', { key: 'hint', style: { fontSize: T.font.small, color: C.sub } }, '作用域：' + (projectId ? '项目 ' + projectId + '（未设置时回落到全局）' : '全局')),
      ])
    }

    // Clarify page: the single registration entry. Left = pending box + pool,
    // right = the registration form that jumps straight into the requirement page.
    function ClarifyPage({ projectId, onManage }) {
      const reqs = useApi(projectId ? '/projects/' + projectId + '/requirements?limit=200' : '')
      const [draft, setDraft] = useState({ title: '', sourceText: '' })
      const [attachFiles, setAttachFiles] = useState([])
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
            body: {
              title: draft.title.trim(),
              sourceText: draft.sourceText,
              attachments: attachFiles.map((entry) => ({ name: entry.file.name, contentBase64: entry.base64 })),
            },
          })
          setDraft({ title: '', sourceText: '' })
          setAttachFiles([])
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
            h(Field, { key: 'at', label: '附件（可选）' },
              h(AttachmentPicker, { key: 'p', files: attachFiles, setFiles: setAttachFiles })),
            h('div', { key: 'b', style: { display: 'flex', justifyContent: 'flex-end', marginTop: T.space.sm } }, [
              h(Btn, { tone: 'primary', busy: busy === 'create', onClick: submit }, '澄清需求'),
            ]),
          ]),
        ]),
      ])
    }

    // Pool page: browsing only, creation happens in a modal.
    const POOL_PAGE = 20

    function PoolPage({ projectId, onManage, onDetail }) {
      const [draftKeyword, setDraftKeyword] = useState('')
      const [keyword, setKeyword] = useState('')
      const [status, setStatus] = useState('')
      const [app, setApp] = useState('')
      const [ownerId, setOwnerId] = useState('')
      const [creating, setCreating] = useState(false)
      const [draft, setDraft] = useState({ title: '', sourceText: '' })
      const [attachFiles, setAttachFiles] = useState([])
      const [notice, setNotice] = useState(null)
      const [busy, setBusy] = useState('')
      const [poolPage, setPoolPage] = useState(1)
      const query = '?limit=200' +
        (keyword ? '&keyword=' + encodeURIComponent(keyword) : '') +
        (status ? '&status=' + encodeURIComponent(status) : '') +
        (app ? '&app=' + encodeURIComponent(app) : '') +
        (ownerId ? '&ownerId=' + encodeURIComponent(ownerId) : '')
      const reqs = useApi(projectId ? '/projects/' + projectId + '/requirements' + query : '')
      const usersApi = useApi(projectId ? '/users' : '')
      const rows = reqs.data ? reqs.data.requirements || [] : []
      const appOptions = reqs.data ? reqs.data.apps || [] : []
      const userOptions = usersApi.data ? usersApi.data.users || [] : []
      useEffect(() => { setPoolPage(1) }, [keyword, status, app, ownerId])

      async function create() {
        if (!draft.title.trim()) { setNotice({ text: '标题不能为空', tone: 'error' }); return }
        setBusy('create')
        try {
          await api('/projects/' + projectId + '/requirements', {
            method: 'POST',
            body: {
              title: draft.title.trim(),
              sourceText: draft.sourceText,
              attachments: attachFiles.map((entry) => ({ name: entry.file.name, contentBase64: entry.base64 })),
            },
          })
          setDraft({ title: '', sourceText: '' })
          setAttachFiles([])
          setCreating(false)
          reqs.reload()
          setNotice({ text: '已新增，可在待澄清箱继续处理。', tone: 'ok' })
        } catch (error) {
          setNotice({ text: error.message, tone: 'error' })
        } finally {
          setBusy('')
        }
      }

      const th = { textAlign: 'left', fontWeight: 500, fontSize: T.font.meta, color: C.sub, padding: '0 10px', height: 36, borderBottom: '1px solid ' + C.border, whiteSpace: 'nowrap' }
      const td = { fontSize: T.font.small, padding: '10px', borderBottom: '1px solid ' + C.border, verticalAlign: 'top' }
      const muted = { fontSize: T.font.meta, color: C.sub }
      const pill = (tone, text, key, title) => h('span', {
        key,
        title,
        style: { fontSize: T.font.meta, lineHeight: '18px', padding: '1px 7px', borderRadius: T.radius.pill, background: tone + '16', color: tone, whiteSpace: 'nowrap' },
      }, text)

      function appCell(item) {
        const list = item.involvedApps || []
        if (!list.length) return h('span', { style: muted }, '—')
        const shown = list.slice(0, 2)
        const rest = list.length - shown.length
        return h('div', { style: { display: 'flex', gap: 4, flexWrap: 'wrap' } },
          shown.map((entry, index) => pill(entry.external ? C.warn : C.brand, entry.name, 'a' + index, entry.external ? '外部应用' : entry.name))
            .concat(rest > 0 ? [pill(C.sub, '+' + rest, 'more', list.map((entry) => entry.name).join('、'))] : []))
      }

      function row(item) {
        return h('tr', { key: item.id }, [
          h('td', { key: 'c', style: td }, h('code', { style: { fontSize: T.font.meta, color: C.sub } }, item.code || '待编号')),
          h('td', { key: 't', style: Object.assign({}, td, { minWidth: 200 }) }, h('div', { style: { fontWeight: 500 } }, item.title)),
          h('td', { key: 's', style: td }, h(Chip, { tone: statusTone(item.status) }, item.status)),
          h('td', { key: 'o', style: td }, item.ownerName || h('span', { style: muted }, '未指定')),
          h('td', { key: 'p', style: td }, item.productManager || h('span', { style: muted }, '未填写')),
          h('td', { key: 'a', style: td }, appCell(item)),
          h('td', { key: 'g', style: td }, item.priority && item.priority.grade ? pill(C.brand, item.priority.grade, 'g') : h('span', { style: muted }, '—')),
          h('td', { key: 'm', style: td }, item.milestone && item.milestone.state !== 'none'
            ? h('div', null, [
                h('div', { key: 'l', style: { color: item.milestone.state === 'overdue' ? C.err : C.text } }, item.milestone.label),
                item.milestone.at ? h('div', { key: 'd', style: muted }, String(item.milestone.at).slice(0, 10)) : null,
              ])
            : h('span', { style: muted }, '—')),
          h('td', { key: 'u', style: td }, item.openSuggestions > 0
            ? pill(C.warn, item.openSuggestions + ' 条', 'u')
            : h('span', { style: muted }, '—')),
          h('td', { key: 'up', style: Object.assign({}, td, muted) }, item.updatedAt ? String(fmt(item.updatedAt)) : '—'),
          h('td', { key: 'x', style: td }, h('div', { style: { display: 'flex', gap: 6 } }, [
            h(Btn, { key: 'd', small: true, onClick: () => onDetail(item.id) }, '查看详情'),
            h(Btn, { key: 'm', small: true, onClick: () => onManage(item.id) }, '工作台'),
          ])),
        ])
      }

      const head = ['编号', '需求标题', '状态', '负责人', '产品经理', '涉及应用', '优先级', '最近里程碑', '未闭环建议', '更新时间', '操作']

      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: T.space.md } }, [
        h('div', { key: 'bar', style: { display: 'flex', alignItems: 'center', gap: T.space.sm, flexWrap: 'wrap' } }, [
          h('input', {
            key: 'k',
            placeholder: '搜索标题或编号，回车查询',
            value: draftKeyword,
            onChange: (e) => setDraftKeyword(e.target.value),
            onKeyDown: (e) => { if (e.key === 'Enter') setKeyword(draftKeyword.trim()) },
            style: Object.assign({ width: 240 }, inputCss),
          }),
          h(Btn, { key: 'q', small: true, onClick: () => setKeyword(draftKeyword.trim()) }, '搜索'),
          h('select', { key: 's', value: status, onChange: (e) => setStatus(e.target.value), style: inputCss },
            [''].concat(STATUS_NAMES).map((name) => h('option', { key: name || 'all', value: name }, name || '全部状态'))),
          h('select', { key: 'a', value: app, onChange: (e) => setApp(e.target.value), style: inputCss },
            [h('option', { key: 'all', value: '' }, '全部应用')].concat(appOptions.map((entry) =>
              h('option', { key: entry.id, value: entry.name }, entry.name)))),
          h('select', { key: 'o', value: ownerId, onChange: (e) => setOwnerId(e.target.value), style: inputCss },
            [h('option', { key: 'all', value: '' }, '全部负责人')].concat(userOptions.map((user) =>
              h('option', { key: user.id, value: user.id }, user.name)))),
          h('span', { key: 'sp', style: { flex: 1 } }),
          h(Btn, { key: 'n', tone: 'primary', onClick: () => { setNotice(null); setCreating(true) } }, '新增需求'),
        ]),
        notice ? h(Notice, { key: 'n', text: notice.text, tone: notice.tone, onClose: () => setNotice(null) }) : null,
        reqs.error ? h(Notice, { key: 'e', text: reqs.error, tone: 'error' }) : null,
        !reqs.data ? h(Spinner, { key: 'l' }) : rows.length === 0
          ? h(Empty, { key: 'e', text: '没有匹配的需求' })
          : h('div', { key: 'table' }, [
              h('div', { key: 'wrap', style: Object.assign({}, card, { padding: 0, overflowX: 'auto' }) },
                h('table', { style: { width: '100%', borderCollapse: 'collapse' } }, [
                  h('thead', { key: 'h' }, h('tr', null, head.map((text) => h('th', { key: text, style: th }, text)))),
                  h('tbody', { key: 'b' }, slicePage(rows, poolPage, POOL_PAGE).map(row)),
                ])),
              h('div', { key: 'pg', style: { display: 'flex', alignItems: 'center', gap: 8, padding: '4px 2px' } }, [
                h('span', { key: 'n', style: { fontSize: T.font.meta, color: C.sub } }, '共 ' + rows.length + ' 条'),
                h(Pager, { key: 'p', page: poolPage, total: rows.length, size: POOL_PAGE, onChange: setPoolPage }),
              ]),
            ]),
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
              h(Field, { key: 'at', label: '附件（可选）' },
                h(AttachmentPicker, { key: 'p', files: attachFiles, setFiles: setAttachFiles })),
            ])
          : null,
      ])
    }

    // Requirement detail: what the requirement accumulated, with click-to-edit fields.
    /** 上线回写：已上线需求自动生成记忆事实与功能索引增量提案，确认后生效。 */
    function LaunchWritebackCard({ projectId, requirementId, canEdit }) {
      const url = '/projects/' + projectId + '/memory/writebacks?requirementId=' + encodeURIComponent(requirementId)
      const data = useApi(url)
      const [busy, setBusy] = useState('')
      const [error, setError] = useState(null)
      const [reason, setReason] = useState('')
      const list = (data.data && data.data.writebacks) || []
      const open = list.find((item) => item.status === 'proposed') || null
      const latest = list[0] || null

      async function generate() {
        setBusy('generate')
        setError(null)
        try {
          await api('/projects/' + projectId + '/memory/writebacks', { method: 'POST', body: { requirementId } })
          data.reload()
        } catch (err) {
          setError(err.message)
        } finally {
          setBusy('')
        }
      }

      async function decide(decision) {
        setBusy('decide')
        setError(null)
        try {
          await api('/projects/' + projectId + '/memory/writebacks/' + open.id + '/decide', {
            method: 'POST',
            body: { decision, reason: decision === 'reject' ? String(reason).trim() : '' },
          })
          setReason('')
          data.reload()
        } catch (err) {
          setError(err.message)
        } finally {
          setBusy('')
        }
      }

      const statusChip = { proposed: [C.warn, '待确认'], confirmed: [C.ok, '已回写'], rejected: [C.idle, '已拒绝'] }[open ? open.status : (latest ? latest.status : '')] || [C.idle, '—']
      return h('section', { style: cardStyle }, [
        h('div', { key: 'h', style: { display: 'flex', alignItems: 'baseline', gap: T.space.sm, flexWrap: 'wrap', marginBottom: T.space.sm } }, [
          h('h3', { key: 't', style: { fontSize: T.font.sub, fontWeight: 600, margin: 0 } }, '上线回写'),
          h('span', { key: 'sp', style: { flex: 1 } }),
          h(Btn, { key: 'rf', small: true, title: '刷新', onClick: () => data.reload() }, '刷新'),
        ]),
        error ? h('div', { key: 'e', style: { fontSize: T.font.meta, color: C.err, marginBottom: 6 } }, error) : null,
        open
          ? h('div', { key: 'open', style: { display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0 } }, [
              h('div', { key: 'h2', style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } }, [
                h(Chip, { key: 's', tone: statusChip[0] }, statusChip[1]),
                h('span', { key: 'v', style: { fontSize: T.font.meta, color: C.sub } }, '分析 V' + (open.version || '—') + ' · ' + fmt(open.createdAt)),
              ]),
              h('div', { key: 'n', style: { fontSize: T.font.small, color: C.sub, lineHeight: 1.6 } },
                '提案包含 ' + open.facts.length + ' 条事实、' + open.features.length + ' 项功能增量；确认后新功能进入已实现集合。'),
              h('div', { key: 'facts', style: { display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 140, overflow: 'auto', minWidth: 0 } },
                open.facts.slice(0, 8).map((fact) => h('div', { key: fact.id, style: { fontSize: T.font.small, lineHeight: 1.5, minWidth: 0, overflowWrap: 'anywhere' } },
                  '· ' + fact.statement)),
                open.facts.length > 8
                  ? h('div', { key: 'more', style: { fontSize: T.font.meta, color: C.sub } }, '…共 ' + open.facts.length + ' 条')
                  : null),
              open.features.length
                ? h('div', { key: 'feat', style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
                    open.features.map((feature, index) => h(Chip, {
                      key: index,
                      tone: feature.changeType === 'new' ? C.brand : C.idle,
                    }, (feature.changeType === 'new' ? '新增 · ' : '更新 · ') + feature.name)))
                : null,
              canEdit
                ? h('div', { key: 'ops', style: { display: 'flex', flexDirection: 'column', gap: 6, marginTop: 2 } }, [
                    h('input', {
                      key: 'r', value: reason, placeholder: '拒绝原因（确认回写时留空）',
                      onChange: (event) => setReason(event.target.value),
                      style: { width: '100%', padding: '6px 10px', border: '1px solid ' + C.border, borderRadius: T.radius.box, background: C.layer1, color: C.text, fontSize: 12, boxSizing: 'border-box' },
                    }),
                    h('div', { key: 'b', style: { display: 'flex', gap: 6 } }, [
                      h(Btn, { key: 'c', small: true, tone: 'primary', busy: busy === 'decide', onClick: () => decide('confirm') }, '确认回写'),
                      h(Btn, { key: 'x', small: true, busy: busy === 'decide', onClick: () => decide('reject') }, '拒绝'),
                    ]),
                  ])
                : null,
            ])
          : h('div', { key: 'np', style: { display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0 } }, [
              latest && latest.status === 'confirmed'
                ? h('div', { key: 'c', style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } }, [
                    h(Chip, { key: 's', tone: C.ok }, '已回写'),
                    h('span', { key: 'd', style: { fontSize: T.font.meta, color: C.sub } },
                      latest.decidedAt ? '于 ' + fmt(latest.decidedAt) + ' 写入记忆与功能索引' : ''),
                  ])
                : null,
              latest && latest.status === 'rejected'
                ? h('div', { key: 'r', style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } }, [
                    h(Chip, { key: 's', tone: C.idle }, '已拒绝'),
                    h('span', { key: 'd', style: { fontSize: T.font.meta, color: C.sub, minWidth: 0, overflowWrap: 'anywhere' } }, latest.reason || ''),
                  ])
                : null,
              h('div', { key: 'b', style: { fontSize: T.font.small, color: C.sub, lineHeight: 1.6 } },
                '需求上线后自动生成记忆事实与功能索引增量提案；确认后新功能进入已实现集合，供后续分析复用。'),
              canEdit
                ? h(Btn, {
                    key: 'g', small: true, busy: busy === 'generate', onClick: generate,
                  }, latest ? '再次生成提案' : '生成回写提案')
                : null,
            ]),
      ])
    }

    function DossierPage({ requirementId, onBack, onManage }) {
      const data = useApi(requirementId ? '/requirements/' + requirementId + '/dossier' : '')
      const usersApi = useApi(requirementId ? '/users' : '')
      const [notice, setNotice] = useState(null)
      const [busy, setBusy] = useState('')
      const [cardBusy, setCardBusy] = useState('')
      const [cardErrors, setCardErrors] = useState({})
      const [contentOpen, setContentOpen] = useState(false)
      const [contentOverflow, setContentOverflow] = useState(false)
      const contentRef = useRef(null)
      useEffect(() => {
        if (contentOpen || !contentRef.current) return
        setContentOverflow(contentRef.current.scrollHeight > 500)
      }, [data.data, contentOpen])
      if (data.error) return h('div', { style: { padding: 16 } }, h(Notice, { text: data.error, tone: 'error' }))
      if (!data.data) return h('div', { style: { padding: 16, color: C.sub } }, '加载中…')
      const d = data.data
      const r = d.requirement
      const requester = d.requester || {}
      const analysis = d.analysis ? d.analysis.analysis || {} : null
      const users = (usersApi.data && usersApi.data.users) || []
      const userOptions = users.map((item) => ({ value: item.id, label: item.name + (item.title ? ' · ' + item.title : '') }))
      const userName = (id) => {
        const found = users.find((item) => item.id === id)
        return found ? found.name : ''
      }
      const canEdit = actRole === 'pm' || actRole === 'admin'
      const baseUpdatedAt = d.basic.updatedAt
      async function reloadDossier() {
        if (data.reload) data.reload()
      }
      async function saveBasic(patch) {
        await api('/requirements/' + requirementId, { method: 'PATCH', body: Object.assign({ baseUpdatedAt }, patch) })
        await reloadDossier()
      }
      async function saveSubmit(patch) {
        await api('/requirements/' + requirementId + '/submit-info', { method: 'POST', body: Object.assign({ baseUpdatedAt }, patch) })
        await reloadDossier()
      }
      async function saveRoles(key, value) {
        const roles = Object.assign({}, d.roles || {}, { [key]: value || null })
        await api('/requirements/' + requirementId + '/roles', { method: 'POST', body: { roles, baseUpdatedAt } })
        await reloadDossier()
      }
      async function saveMilestone(key, value) {
        await api('/requirements/' + requirementId + '/milestones', { method: 'PATCH', body: { [key]: value, baseUpdatedAt } })
        await reloadDossier()
      }
      async function runCard(key, task) {
        setCardBusy(key)
        setCardErrors((prev) => Object.assign({}, prev, { [key]: '' }))
        try {
          await task()
          await reloadDossier()
        } catch (error) {
          setCardErrors((prev) => Object.assign({}, prev, { [key]: error.message }))
        } finally {
          setCardBusy('')
        }
      }
      function advance(to, label) {
        return runCard('advance', async () => {
          await api('/requirements/' + requirementId + '/actions', {
            method: 'POST',
            body: { action: 'advance_status', summary: '推进到 ' + label, payload: { to } },
          })
        })
      }
      function confirmPool() {
        return runCard('confirm', async () => {
          await api('/requirements/' + requirementId + '/actions', {
            method: 'POST',
            body: { action: 'confirm_requirement', summary: '确认入池并分配编号', payload: {} },
          })
        })
      }
      // Stage generation lives in the bound session: page buttons only hand the
      // task to the agent, which must load the stage skill and submit a proposal.
      function askSession(key, text) {
        return runCard(key, async () => {
          await api('/session/say', { method: 'POST', body: { requirementId, text } })
          if (onManage) onManage()
        })
      }
      function generateFlowchart() {
        return askSession('flowchart',
          '请使用已绑定的流程图技能（prd-visuals 或 archify），按当前分析版本生成流程图，并提交 generate_flowchart 提案，等我确认。')
      }
      function generateSpec() {
        return askSession('spec',
          '请使用需求文档技能组装需求规格说明书，提交 generate_spec 提案，等我确认。')
      }
      function generateIterationSpec() {
        return runCard('iteration', async () => {
          await api('/projects/' + (d.project && d.project.id ? d.project.id : r.project_id) + '/iterations/' + d.iteration.id + '/spec', {
            method: 'POST',
            body: {},
          })
        })
      }

      const priorities = d.basic.priority || {}
      const flow = (d.flowcharts || [])[0] || null
      const prototype = (d.prototypes || [])[0] || null
      const pages = prototype ? prototype.pages || [] : []
      const spec = (d.specs || [])[0] || null
      const iteration = d.iteration || null
      const iterationSpec = iteration ? iteration.spec : null
      const flowSteps = (analysis && Array.isArray(analysis.flows) ? analysis.flows : [])
        .map((step) => (typeof step === 'string' ? { name: step } : { name: step.name || step.title || '' }))
        .filter((step) => step.name)
      const transitions = d.transitions || []
      const milestones = d.milestones || {}
      const milestoneFields = milestones.fields || []
      const events = d.events || []
      const cardStyle = Object.assign({}, card, { padding: 14, minWidth: 0, overflowWrap: 'anywhere', wordBreak: 'break-word' })
      const clarAnswers = (d.clarification && d.clarification.answers) || {}
      const clarifyValue = (key) => {
        const found = clarAnswers[key]
        if (!found) return ''
        return typeof found === 'string' ? found : String(found.value || '')
      }
      const detailGoal = clarifyValue('goal')
      const detailScope = clarifyValue('scope')
      const descriptionValue = r.description
        || (analysis && analysis.description)
        || detailGoal
        || detailScope
        || ''
      const detailDesigns = analysis && Array.isArray(analysis.applicationDesigns) ? analysis.applicationDesigns : []
      const detailRuleRows = []
      const detailSupportRows = []
      const scopeOfItem = (appName, item) => [appName, analysisItemModule(item)].filter(Boolean).join(' · ')
      const collectRows = (rows, appName, items) => (Array.isArray(items) ? items : []).forEach((item) => {
        const name = analysisItemName(item)
        if (name) rows.push({ scope: scopeOfItem(appName, item), name })
      })
      detailDesigns.forEach((design) => {
        collectRows(detailRuleRows, design.name, design.rules)
        collectRows(detailSupportRows, design.name, design.supportFunctions)
      })
      collectRows(detailRuleRows, '公共规则', analysis && analysis.rules)
      collectRows(detailSupportRows, '公共支撑', analysis && analysis.supportFunctions)
      const groupLabel = (key, text) => h('div', {
        key: 'g-' + key,
        style: { fontSize: T.font.meta, fontWeight: 600, color: C.sub, margin: T.space.md + 'px 0 ' + T.space.xs + 'px' },
      }, text)
      const info = (key, title, value) => h('div', { key, style: { minWidth: 0 } }, [
        h('div', { key: 'l', style: { fontSize: T.font.meta, color: C.sub } }, title),
        h('div', { key: 'v', style: { fontSize: T.font.small, lineHeight: 1.6, marginTop: 2, minWidth: 0 } },
          value == null || value === '' ? '未填写' : value),
      ])
      const stateLabel = (value, stale) => {
        if (!value) return ['未生成', C.idle]
        const known = {
          draft: ['草稿', C.warn],
          published: ['已发布', C.ok],
          confirmed: ['已确认', C.ok],
          rendered: ['已生成', C.ok],
          open: ['进行中', C.warn],
        }[value] || [value, C.idle]
        return [known[0] + (stale ? ' · 已过期' : ''), stale ? C.warn : known[1]]
      }
      function docCard(props) {
        const status = props.status || ['未生成', C.idle]
        const preview = props.preview
        const generate = props.generate
        return h('div', { key: props.key, style: Object.assign({}, cardStyle, { display: 'flex', flexDirection: 'column', gap: T.space.sm }) }, [
          h('div', { key: 'h', style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } }, [
            h('strong', { key: 't', style: { fontSize: T.font.body } }, props.title),
            h(Chip, { key: 's', tone: status[1] }, status[0]),
            h('span', { key: 'sp', style: { flex: 1 } }),
            props.meta ? h('span', { key: 'm', style: { fontSize: T.font.meta, color: C.sub } }, props.meta) : null,
          ]),
          h('div', { key: 'b', style: { fontSize: T.font.small, color: C.sub, lineHeight: 1.6 } }, props.body || ''),
          props.hint ? h('div', { key: 'hint', style: { fontSize: T.font.meta, color: C.sub, lineHeight: 1.5 } }, props.hint) : null,
          cardErrors[props.key] ? h('div', { key: 'err', style: { fontSize: T.font.meta, color: C.err, lineHeight: 1.5 } }, cardErrors[props.key]) : null,
          preview || generate || (props.actions || []).length
            ? h('div', { key: 'a', style: { display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 'auto' } }, [
                preview ? h(Btn, { key: 'p', small: true, tone: 'primary', busy: busy === 'preview', onClick: preview.onClick }, preview.label || '预览') : null,
                preview && preview.annotated ? h(Btn, { key: 'pa', small: true, onClick: preview.annotated.onClick, title: preview.annotated.title || '打开可标注页面，在页面上点选元素写修改意见' }, preview.annotated.label || '标注版') : null,
                ...(props.actions || []).map((action, index) => h(Btn, {
                  key: 'x' + index, small: true, busy: action.busy, disabled: action.disabled,
                  title: action.title || '', onClick: action.onClick,
                }, action.label)),
                generate
                  ? h(Btn, {
                      key: 'g',
                      small: true,
                      tone: preview ? undefined : 'primary',
                      busy: cardBusy === props.key,
                      disabled: Boolean(generate.disabled || cardBusy),
                      title: generate.hint || '',
                      onClick: generate.onClick,
                    }, generate.label || '生成')
                  : null,
              ].filter(Boolean))
            : null,
        ])
      }

      const flowStatus = flow ? ['已生成', C.ok] : ['未生成', C.idle]
      const protoStatus = stateLabel(prototype && prototype.status)
      const specStatus = stateLabel(spec && spec.status)
      const iterStatus = stateLabel(iterationSpec && iterationSpec.status, iterationSpec && iterationSpec.stale)
      const flowDisabled = !canEdit || !flowSteps.length || !['需求分析中', '需求评审中'].includes(r.status)
      const flowHint = !analysis
        ? '先在工作台生成分析版本。'
        : !flowSteps.length
          ? '分析里还没有业务流程步骤，无法生成流程图。'
          : !['需求分析中', '需求评审中'].includes(r.status)
            ? '仅在需求分析中或需求评审中可以生成流程图。'
            : !canEdit ? '当前角色只可查看。' : ''
      const specDisabled = !canEdit || !analysis || !prototype || prototype.status !== 'confirmed' || r.status !== '需求分析中'
      const specHint = !analysis
        ? '先生成分析版本。'
        : !prototype || prototype.status !== 'confirmed'
          ? '需先确认原型，才能组装说明书。'
          : r.status !== '需求分析中'
            ? '仅在需求分析中可以组装说明书。'
            : !canEdit ? '当前角色只可查看。' : ''

      const blocked = transitions.filter((item) => !item.allowed && (item.issues || []).length)
      const overdue = milestones.overdue || []
      const allowed = transitions.find((item) => item.allowed)
      let nextTitle = '当前阶段已完成'
      let nextBody = '没有可以继续推进的状态，按需发起变更或等待排期。'
      let nextAction = null
      if (r.status === '需求调研中') {
        nextTitle = '确认入池并分配编号'
        nextBody = (d.gapLabels || []).length ? '先补齐澄清缺口：' + d.gapLabels.join('、') : '澄清清单已齐全，可以确认入池。'
        nextAction = canEdit
          ? h(ConfirmPoolButton, { key: 'confirm', busy: cardBusy === 'confirm', onConfirm: confirmPool })
          : null
      } else if (blocked.length) {
        nextTitle = '先处理门禁'
        nextBody = blocked[0].issues.join('；')
        nextAction = onManage ? h(Btn, { key: 'go', small: true, onClick: onManage }, '进入工作台处理') : null
      } else if (overdue.length) {
        nextTitle = '里程碑逾期'
        nextBody = overdue[0].label + ' 计划 ' + overdue[0].plan + '，尚未回填实际日期。'
        nextAction = onManage ? h(Btn, { key: 'go', small: true, onClick: onManage }, '进入工作台处理') : null
      } else if (allowed) {
        nextTitle = '可以推进到「' + allowed.label + '」'
        nextBody = '门禁已通过；推进后会记录里程碑与事件。'
        nextAction = canEdit
          ? h(Btn, { key: 'go', small: true, tone: 'primary', busy: cardBusy === 'advance', onClick: () => advance(allowed.to, allowed.label) }, '推进')
          : null
      }

      return h('div', {
        style: {
          display: 'flex',
          flexDirection: 'column',
          gap: T.space.lg,
          minWidth: 0,
          color: C.text,
          fontSize: T.font.body,
        },
      }, [
        h('div', {
          key: 'head',
          style: { display: 'flex', alignItems: 'center', gap: T.space.sm, flexWrap: 'wrap', minWidth: 0 },
        }, [
          h(Btn, { key: 'b', small: true, onClick: onBack }, '← 返回'),
          h('h2', { key: 't', style: { fontSize: T.font.page, fontWeight: 600, margin: 0, minWidth: 0 } }, r.title),
          h('code', { key: 'c', style: { fontSize: T.font.meta, color: C.sub } }, r.code || '未编号'),
          h(Chip, { key: 's', tone: statusTone(r.status) }, r.status),
          h('span', { key: 'sp', style: { flex: 1 } }),
          onManage ? h(Btn, { key: 'm', small: true, tone: 'primary', onClick: onManage }, '进入需求管理') : null,
        ]),
        notice ? h(Notice, { key: 'notice', text: notice.text, tone: notice.tone, onClose: () => setNotice(null) }) : null,
        h('div', {
          key: 'body',
          style: { display: 'flex', flexWrap: 'wrap', gap: T.space.lg, alignItems: 'flex-start', minWidth: 0 },
        }, [
          h('div', {
            key: 'main',
            style: { flex: '1 1 560px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: T.space.lg },
          }, [
            h('section', { key: 'basic', style: cardStyle }, [
              h('h3', { key: 't', style: { fontSize: T.font.sub, fontWeight: 600, margin: '0 0 ' + T.space.sm + 'px' } }, '基本信息'),
              h(InlineField, { key: 'title', label: '需求名称', value: r.title, disabled: !canEdit, onSave: (v) => saveBasic({ title: v }) }),
              h(InlineField, { key: 'desc', label: '需求说明', value: descriptionValue, multiline: true, disabled: !canEdit, onSave: (v) => saveBasic({ description: v }) }),
              groupLabel('submit', '提交方'),
              h('div', {
                key: 'submit',
                style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: T.space.sm, minWidth: 0 },
              }, [
                h(InlineField, { key: 'ent', label: '提交单位', value: d.submitter && d.submitter.enterprise, disabled: !canEdit, onSave: (v) => saveSubmit({ enterprise: v }) }),
                h(InlineField, { key: 'dep', label: '提交部门', value: d.submitter && d.submitter.department, disabled: !canEdit, onSave: (v) => saveSubmit({ department: v }) }),
                h(InlineField, { key: 'nm', label: '提交人', value: d.submitter && d.submitter.name, disabled: !canEdit, onSave: (v) => saveSubmit({ name: v }) }),
                h(InlineField, { key: 'pos', label: '职务', value: d.submitter && d.submitter.position, disabled: !canEdit, onSave: (v) => saveSubmit({ position: v }) }),
                info('level', '提出人级别', (d.submitter && d.submitter.levelText) || '未填写'),
                info('contact', '联系方式', (d.submitter && d.submitter.contact) || '未填写'),
              ]),
              groupLabel('readonly', '只读信息'),
              h('div', {
                key: 'readonly',
                style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: T.space.md, minWidth: 0 },
              }, [
                info('code', '需求编号', r.code || '未编号'),
                info('status', '当前状态', h(Chip, { tone: statusTone(r.status) }, d.basic.statusLabel || r.status)),
                info('stage', '所属环节', (d.status && (d.status.stageLabel || d.status.stage)) || '—'),
                info('priority', '优先级', priorities.grade || '未评分'),
                info('iteration', '所属迭代', iteration ? iteration.name : '未排期'),
                info('apps', '涉及应用', (d.involvedApps || []).map((item) => item.name + (item.confidence ? '（' + item.confidence + '）' : '')).join('、')),
                info('created', '创建时间', fmt(d.basic.createdAt)),
                info('updated', '更新时间', fmt(d.basic.updatedAt)),
                info('requester', '提出方', [requester.enterprise, requester.department, requester.name].filter(Boolean).join(' / ')),
              ]),
            ]),
            h('section', { key: 'content', style: cardStyle }, [
              h('div', { key: 'h', style: { display: 'flex', alignItems: 'baseline', gap: T.space.sm, flexWrap: 'wrap' } }, [
                h('h3', { key: 't', style: { fontSize: T.font.sub, fontWeight: 600, margin: 0 } }, '需求内容'),
                h('span', { key: 'm', style: { fontSize: T.font.meta, color: C.sub } },
                  analysis ? '来自分析 V' + d.analysis.version : '尚未生成分析版本'),
              ]),
              h('div', {
                key: 'body',
                ref: contentRef,
                style: contentOpen
                  ? { minWidth: 0 }
                  : { position: 'relative', maxHeight: 500, overflow: 'hidden' },
              }, [
              h('div', { key: 'goal', style: { marginTop: T.space.sm } }, [
                h('div', { key: 'l', style: analysisSubLabel() }, '需求目标'),
                h('div', { key: 'v', style: { fontSize: T.font.small, lineHeight: 1.6, whiteSpace: 'pre-wrap' } },
                  detailGoal || '尚未填写需求目标，可在需求管理的澄清环节补充'),
              ]),
              h('div', { key: 'design', style: { marginTop: T.space.md } }, [
                h('div', { key: 'l', style: analysisSubLabel() }, '功能设计'),
                detailDesigns.length
                  ? h('div', { key: 'v' }, detailDesigns.map((design, index) =>
                      renderAnalysisDesign(design, 'detail-' + index + '-', { rules: false, support: false })))
                  : h('div', { key: 'v', style: { fontSize: T.font.small, color: C.sub, lineHeight: 1.6 } },
                      analysis && (analysis.functions || []).length
                        ? renderAnalysisDesign({ name: '全部应用', functions: analysis.functions }, 'detail-flat-', { rules: false, support: false })
                        : '尚未生成功能设计'),
              ]),
              h('div', { key: 'rules', style: { marginTop: T.space.md } }, [
                h('div', { key: 'l', style: analysisSubLabel() }, '业务规则说明'),
                detailRuleRows.length
                  ? h('ul', { key: 'v', style: { margin: 0, paddingLeft: 16, fontSize: T.font.small, lineHeight: 1.6 } },
                      detailRuleRows.map((row, index) => h('li', { key: index }, [
                        h('span', { key: 'p', style: { color: C.sub } }, row.scope ? row.scope + '：' : ''),
                        row.name,
                      ])))
                  : h('div', { key: 'v', style: { fontSize: T.font.small, color: C.sub } }, '暂无业务规则'),
              ]),
              h('div', { key: 'support', style: { marginTop: T.space.md } }, [
                h('div', { key: 'l', style: analysisSubLabel() }, '支撑功能'),
                detailSupportRows.length
                  ? h('ul', { key: 'v', style: { margin: 0, paddingLeft: 16, fontSize: T.font.small, lineHeight: 1.6 } },
                      detailSupportRows.map((row, index) => h('li', { key: index }, [
                        h('span', { key: 'p', style: { color: C.sub } }, row.scope ? row.scope + '：' : ''),
                        row.name,
                      ])))
                  : h('div', { key: 'v', style: { fontSize: T.font.small, color: C.sub } }, '暂无支撑功能'),
              ]),
              h('div', { key: 'integration', style: { marginTop: T.space.md } }, [
                h('div', { key: 'l', style: analysisSubLabel() }, '集成关系'),
                renderAnalysisIntegration(analysis || {}),
              ]),
              !contentOpen && contentOverflow
                ? h('div', {
                    key: 'fade',
                    style: {
                      position: 'absolute', left: 0, right: 0, bottom: 0, height: 48, pointerEvents: 'none',
                      background: 'linear-gradient(' + C.layer1 + '00, ' + C.layer1 + ')',
                    },
                  })
                : null,
              ]),
              contentOverflow || contentOpen
                ? h('div', { key: 'toggle', style: { display: 'flex', justifyContent: 'center', marginTop: T.space.sm } }, [
                    h(Btn, { small: true, onClick: () => setContentOpen(!contentOpen) }, contentOpen ? '收起' : '展开全部'),
                  ])
                : null,
            ]),
            h('section', { key: 'track', style: cardStyle }, [
              h('div', { key: 'h', style: { display: 'flex', alignItems: 'baseline', gap: T.space.sm, flexWrap: 'wrap', marginBottom: T.space.sm } }, [
                h('h3', { key: 't', style: { fontSize: T.font.sub, fontWeight: 600, margin: 0 } }, '需求追踪'),
                h('span', { key: 'm', style: { fontSize: T.font.meta, color: C.sub } }, '里程碑计划与实际时间'),
              ]),
              h('div', { key: 'ms', style: { overflowX: 'auto', minWidth: 0 } }, [
                h('table', { key: 't', style: { width: '100%', borderCollapse: 'collapse', fontSize: T.font.small } }, [
                  h('thead', { key: 'h' }, h('tr', { key: 'r' }, [
                    h('th', { key: 'n', style: { textAlign: 'left', padding: '6px 8px', color: C.sub, fontWeight: 500, borderBottom: '1px solid ' + C.border } }, '节点'),
                    h('th', { key: 'p', style: { textAlign: 'left', padding: '6px 8px', color: C.sub, fontWeight: 500, borderBottom: '1px solid ' + C.border } }, '计划'),
                    h('th', { key: 'a', style: { textAlign: 'left', padding: '6px 8px', color: C.sub, fontWeight: 500, borderBottom: '1px solid ' + C.border } }, '实际'),
                    h('th', { key: 's', style: { textAlign: 'left', padding: '6px 8px', color: C.sub, fontWeight: 500, borderBottom: '1px solid ' + C.border } }, '状态'),
                  ])),
                  h('tbody', { key: 'b' }, milestoneFields.length
                    ? milestoneFields.map((field) => h('tr', { key: field.key }, [
                        h('td', { key: 'n', style: { padding: '6px 8px', borderBottom: '1px solid ' + C.border, color: field.overdue ? C.err : C.text } }, field.label),
                        h('td', { key: 'p', style: { padding: '6px 8px', borderBottom: '1px solid ' + C.border, color: C.sub } }, field.plan || '—'),
                        h('td', { key: 'a', style: { padding: '6px 8px', borderBottom: '1px solid ' + C.border, minWidth: 120 } },
                          canEdit
                            ? h(InlineField, {
                                compact: true,
                                label: field.label,
                                type: 'date',
                                value: field.actual || '',
                                hint: field.auto ? '由状态推进自动记录' : '',
                                onSave: (v) => saveMilestone(field.key, v),
                              })
                            : h('span', { style: { color: field.overdue ? C.err : C.text } }, field.actual || '—')),
                        h('td', { key: 's', style: { padding: '6px 8px', borderBottom: '1px solid ' + C.border } },
                          h(Chip, {
                            tone: field.actual ? C.ok : field.overdue ? C.err : C.idle,
                          }, field.actual ? '已完成' : field.overdue ? '已逾期' : field.auto ? '自动记录' : '未开始')),
                      ]))
                    : h('tr', { key: 'e' }, h('td', { colSpan: 4, style: { padding: '10px 8px', color: C.sub } }, '还没有时间节点。'))),
                ]),
              ]),
            ]),
          ]),
          h('div', {
            key: 'rail',
            style: { flex: '0 0 300px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: T.space.lg },
          }, [
            h('section', { key: 'next', style: cardStyle }, [
              h('h3', { key: 't', style: { fontSize: T.font.sub, fontWeight: 600, margin: '0 0 ' + T.space.sm + 'px' } }, '下一步'),
              h('strong', { key: 'n', style: { display: 'block', fontSize: T.font.body, lineHeight: 1.5 } }, nextTitle),
              h('div', { key: 'b', style: { fontSize: T.font.small, color: C.sub, lineHeight: 1.6, margin: '4px 0 ' + T.space.sm + 'px' } }, nextBody),
              nextAction,
            ]),
            h('section', { key: 'status', style: cardStyle }, [
              h('div', { key: 'h', style: { display: 'flex', alignItems: 'baseline', gap: T.space.sm, flexWrap: 'wrap', marginBottom: T.space.sm } }, [
                h('h3', { key: 't', style: { fontSize: T.font.sub, fontWeight: 600, margin: 0 } }, '状态推进'),
                h(Chip, { key: 's', tone: statusTone(r.status) }, r.status),
              ]),
              cardErrors.advance ? h('div', { key: 'err', style: { fontSize: T.font.meta, color: C.err, marginBottom: 6 } }, cardErrors.advance) : null,
              h('div', { key: 'rows', style: { display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0 } }, transitions.length
                ? transitions.map((item) => h('div', { key: item.to, style: { display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 } }, [
                    h(Btn, {
                      key: 'go',
                      small: true,
                      disabled: !item.allowed || !canEdit || cardBusy === 'advance',
                      busy: cardBusy === 'advance',
                      onClick: () => advance(item.to, item.label),
                    }, '→ ' + item.label),
                    h('span', { key: 'i', style: { fontSize: T.font.meta, lineHeight: 1.5, color: item.issues.length ? C.warn : C.ok } },
                      item.issues.length ? item.issues.join('；') : '门禁通过'),
                  ]))
                : h(Empty, { key: 'e', text: '当前状态没有可推进项。' })),
              r.status === '需求调研中'
                ? h('div', { key: 'confirm', style: { marginTop: T.space.sm } }, [
                    h(ConfirmPoolButton, { key: 'c', busy: cardBusy === 'confirm', onConfirm: confirmPool }),
                  ])
                : null,
            ]),
            h('section', { key: 'docs', style: { display: 'flex', flexDirection: 'column', gap: T.space.md, minWidth: 0 } }, [
              h('div', { key: 'h', style: { display: 'flex', alignItems: 'baseline', gap: T.space.sm, flexWrap: 'wrap' } }, [
                h('h3', { key: 't', style: { fontSize: T.font.sub, fontWeight: 600, margin: 0 } }, '过程文档'),
                h('span', { key: 'm', style: { fontSize: T.font.meta, color: C.sub } }, '流程图 / 原型 / 需求说明书 / 迭代说明书'),
              ]),
              h('div', {
                key: 'grid',
                style: { display: 'grid', gridTemplateColumns: '1fr', gap: T.space.md, minWidth: 0 },
              }, [
                docCard({
                  key: 'flowchart',
                  title: '流程图',
                  status: flowStatus,
                  meta: flow ? 'V' + flow.analysisVersion + (flow.skill ? ' · ' + flow.skill : '') : '',
                  body: flow ? '生成于 ' + fmt(flow.createdAt) : '还没有流程图。',
                  preview: flow ? {
                    label: '预览',
                    onClick: () => openPreview(previewPathOf('flowchart', { id: flow.id, annotated: true })),
                    annotated: { label: '原版', onClick: () => openPreview(previewPathOf('flowchart', { id: flow.id })), title: '打开原始页面（不带标注）' },
                  } : null,
                  actions: [],
                  generate: canEdit ? { label: '去会话生成', onClick: generateFlowchart, disabled: flowDisabled, hint: flowHint } : null,
                  hint: flowDisabled && canEdit ? flowHint : '',
                }),
                docCard({
                  key: 'prototype',
                  title: '界面原型',
                  status: protoStatus,
                  meta: prototype ? 'V' + prototype.version : '',
                  body: prototype ? pages.length + ' 页 · ' + fmt(prototype.createdAt) : '还没有界面原型。',
                  preview: prototype && pages.length ? {
                    label: '预览',
                    onClick: () => openPreview(previewPathOf('prototype', { id: prototype.id, page: 0, annotated: true })),
                    annotated: { label: '原版', onClick: () => openPreview(previewPathOf('prototype', { id: prototype.id, page: 0 })), title: '打开原始页面（不带标注）' },
                  } : null,
                  actions: [],
                  generate: canEdit && onManage
                    ? { label: '去工作台生成', onClick: onManage, hint: '原型由会话按技能生成，进入工作台继续。' }
                    : null,
                  hint: !canEdit ? '当前角色只可查看。' : '',
                }),
                docCard({
                  key: 'spec',
                  title: '需求说明书',
                  status: specStatus,
                  meta: spec ? 'V' + spec.version : '',
                  body: spec
                    ? '生成于 ' + fmt(spec.createdAt) + (spec.quality
                        ? (spec.quality.conclusion === 'pass' ? ' · 质检通过' : ' · 需修改（' + (spec.quality.blockers || 0) + ' 项阻断）')
                        : ' · 未质检')
                    : '还没有需求说明书。',
                  preview: spec ? {
                    label: '预览',
                    onClick: () => openPreview(previewPathOf('spec', { id: spec.id, annotated: true })),
                    annotated: { label: '原版', onClick: () => openPreview(previewPathOf('spec', { id: spec.id })), title: '打开原始页面（不带标注）' },
                  } : null,
                  actions: [],
                  generate: canEdit ? { label: '去会话生成', onClick: generateSpec, disabled: specDisabled, hint: specHint } : null,
                  hint: specDisabled && canEdit ? specHint : '',
                }),
                docCard({
                  key: 'iteration',
                  title: '迭代说明书',
                  status: iterStatus,
                  meta: iterationSpec ? 'V' + iterationSpec.version : (iteration ? iteration.name : '未排期'),
                  body: iterationSpec ? '生成于 ' + fmt(iterationSpec.createdAt) : (iteration ? '该迭代尚未生成说明书。' : '需求尚未排入迭代。'),
                  preview: iterationSpec ? {
                    label: '预览',
                    onClick: () => openPreview(previewPathOf('iteration-spec', { id: iterationSpec.id, annotated: true })),
                    annotated: { label: '原版', onClick: () => openPreview(previewPathOf('iteration-spec', { id: iterationSpec.id })), title: '打开原始页面（不带标注）' },
                  } : null,
                  actions: [],
                  generate: canEdit ? {
                    onClick: generateIterationSpec,
                    disabled: !iteration,
                    hint: iteration ? '按当前迭代范围生成，可能较慢。' : '先在工作台把需求排入迭代。',
                  } : null,
                  hint: !canEdit ? '当前角色只可查看。' : (!iteration ? '先在工作台把需求排入迭代。' : ''),
                }),
              ]),
            ]),
            h('section', { key: 'attachments', style: cardStyle }, [
              h('div', { key: 'h', style: { display: 'flex', alignItems: 'baseline', gap: T.space.sm, flexWrap: 'wrap', marginBottom: T.space.xs } }, [
                h('h3', { key: 't', style: { fontSize: T.font.sub, fontWeight: 600, margin: 0 } }, '需求附件'),
                h('span', { key: 'm', style: { fontSize: T.font.meta, color: C.sub } }, '登记 / 澄清时上传的原始材料'),
              ]),
              (() => {
                const attachments = d.attachments || []
                const projectId = (d.project && d.project.id) || r.project_id
                if (!attachments.length) return h('div', { key: 'e', style: { fontSize: T.font.small, color: C.sub, padding: '4px 0' } }, '尚无上传附件。')
                return h('div', {
                  key: 'list',
                  style: { display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 },
                }, attachments.map((item, index) => h('div', {
                  key: item.id || index,
                  style: { display: 'flex', flexDirection: 'column', gap: 4, padding: '6px 0', borderBottom: '1px solid ' + C.border },
                }, [
                  h('div', { key: 'top', style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', minWidth: 0 } }, [
                    h('span', { key: 'n', style: { fontSize: T.font.small, fontWeight: 500, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, item.name),
                    h(Chip, { key: 's', tone: C.idle }, item.sectionLabel || item.section || '需求原始材料'),
                    h(Chip, { key: 'x', tone: item.extractable ? C.ok : C.warn }, item.extractable ? '可提取正文' : '截图或不可提取'),
                  ]),
                  h('div', { key: 'meta', style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } }, [
                    h('span', { key: 't', style: { fontSize: T.font.meta, color: C.sub } }, item.createdAt ? fmt(item.createdAt) : ''),
                    h('span', { key: 'sp', style: { flex: 1 } }),
                    h(Btn, { key: 'v', small: true, onClick: () => openSourceFile(projectId, item.relPath) }, '原文'),
                    h(Btn, {
                      key: 'd', small: true,
                      onClick: () => downloadFile('/projects/' + projectId + '/docs/file?path=' + encodeURIComponent(item.relPath), item.name),
                    }, '下载'),
                  ]),
                ])))
              })(),
            ]),
            h('section', { key: 'owners', style: cardStyle }, [
              h('h3', { key: 't', style: { fontSize: T.font.sub, fontWeight: 600, margin: '0 0 ' + T.space.xs + 'px' } }, '负责人'),
              [['pm', '产品经理'], ['tech', '技术负责人'], ['test', '测试负责人'], ['implement', '实施负责人']].map(([roleKey, labelText]) =>
                h(InlineField, {
                  key: roleKey,
                  label: labelText,
                  value: (d.roles && d.roles[roleKey]) || '',
                  options: userOptions,
                  format: (v) => userName(v) || v,
                  disabled: !canEdit,
                  onSave: (v) => saveRoles(roleKey, v),
                })),
            ]),
            r.status === '全国推广中'
              ? h(LaunchWritebackCard, {
                  key: 'wb',
                  projectId: (d.project && d.project.id) || r.project_id,
                  requirementId,
                  canEdit,
                })
              : null,
            h('section', { key: 'events', style: cardStyle }, [
              h('h3', { key: 't', style: { fontSize: T.font.sub, fontWeight: 600, margin: '0 0 ' + T.space.xs + 'px' } }, '状态事件'),
              h('div', {
                key: 'list',
                style: { display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 320, overflow: 'auto', minWidth: 0 },
              }, events.length
                ? events.map((event) => h('div', {
                    key: event.id,
                    style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize: T.font.small, padding: '4px 0', borderBottom: '1px solid ' + C.border },
                  }, [
                    h('span', { key: 't', style: { color: C.sub, minWidth: 130 } }, fmt(event.at)),
                    h(Chip, { key: 'ty', tone: C.idle }, event.type),
                    h('span', { key: 'm', style: { flex: 1, minWidth: 120 } }, event.message || ''),
                  ]))
                : h(Empty, { key: 'e', text: '尚无状态事件。' })),
            ]),
          ]),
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
        { key: 'deliverables', label: '知识库' },
        { key: 'settings', label: '设置' },
      ]
      const dataDir = health.data && health.data.dataDir ? health.data.dataDir : '未获取'
      const version = health.data && health.data.version ? health.data.version : 1

      const refreshIcon = h('svg', { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true' }, [
        h('path', { key: 'a', d: 'M13 8a5 5 0 1 1-1.6-3.7', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round' }),
        h('path', { key: 'b', d: 'M13 2.5V5h-2.5', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round', strokeLinejoin: 'round' }),
      ])

      const listBody = section === 'workbench'
        ? h(OverviewPanel, { key: 'ov', projectId, tick, onRegister: () => setSection('clarify'), onOpenPool: () => setSection('pool') })
        : section === 'clarify'
          ? h(ClarifyPage, { key: 'cl', projectId, onManage: openManage })
          : section === 'pool'
            ? h(PoolPage, { key: 'pl', projectId, onManage: openManage, onDetail: openDossier })
            : section === 'iterations'
              ? h(IterationsPanel, { key: 'it', projectId, onOpenIteration: (id) => setView({ mode: 'iteration', id }), onOpenPlan: (id) => setView({ mode: 'iteration-plan', id }) })
              : section === 'deliverables'
                ? h(KnowledgePanel, { key: 'kb', projectId })
                : h(SettingsHome, { key: 'st', projectId, onRefresh: refreshAll })

      const body = view && view.mode === 'iteration-plan'
        ? h(IterationPlanPage, { key: 'itp', iterationId: view.id, projectId, onBack: () => setView({ mode: 'iteration', id: view.id }) })
        : view && view.mode === 'iteration'
        ? h(IterationDetailPage, { key: 'itd', iterationId: view.id, projectId, onBack: () => setView(null), onPlan: () => setView({ mode: 'iteration-plan', id: view.id }), onDetail: (id) => openDossier(id), onManage: (id) => openManage(id) })
        : view && view.mode === 'dossier'
        ? h(DossierPage, { key: 'ds', requirementId: view.id, onBack: () => setView(null), onManage: () => openManage(view.id) })
        : view && view.mode === 'manage'
          ? h(RequirementWorkspace, { key: 'mg', requirementId: view.id, onBack: () => setView(null), onDossier: () => openDossier(view.id) })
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

      const gate = health.loading
        ? null
        : health.error
          ? { reason: '无法连接内核', detail: health.error }
          : health.data && typeof health.data.apiVersion === 'number' && health.data.apiVersion >= MIN_API_VERSION
            ? null
            : {
                reason: '内核接口版本过低',
                detail: health.data && health.data.apiVersion
                  ? '内核接口版本 ' + health.data.apiVersion + '，工作台需要 ≥ ' + MIN_API_VERSION
                  : '内核未返回 apiVersion 契约号',
              }
      if (gate) {
        return h('div', { style: { height: '100%', minHeight: 0, overflow: 'auto', background: C.bg, color: C.text, fontSize: T.font.body, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: T.space.xl + 'px' } }, [
          h('div', { style: Object.assign({}, card, { maxWidth: 560, width: '100%', padding: '24px 28px' }) }, [
            h('h2', { style: { fontSize: T.font.page, fontWeight: 600, margin: '0 0 6px' } }, '插件需要升级'),
            h('div', { style: { fontSize: 13, color: C.sub, lineHeight: 1.7, marginBottom: 14 } },
              gate.reason + '：' + gate.detail + '。内核、Agent、工作台三个包必须来自同一版本；只升级其中一个会出现「接口不存在」。'),
            h('strong', { style: { fontSize: 13, display: 'block', marginBottom: 6 } }, '升级步骤'),
            h('ol', { style: { margin: '0 0 16px', paddingLeft: 20, fontSize: 13, color: C.text, lineHeight: 1.9 } }, [
              h('li', { key: '1' }, '取得与工作台同版本的 pmdesk 三件套插件包（或最新发布包）。'),
              h('li', { key: '2' }, '在 DSH 中卸载旧版 pmdesk 内核、Agent、工作台三个包并安装新版，然后重启 DSH。'),
              h('li', { key: '3' }, '重新打开本页，接口契约一致后自动进入工作台。'),
            ]),
            h('div', { key: 'ops', style: { display: 'flex', gap: 8 } }, [
              h(Btn, { key: 'r', tone: 'primary', onClick: () => health.reload() }, '重新检测'),
            ]),
          ]),
        ])
      }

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

        // Other plugins may take over artifact previews: they resolve
        // `ctx.pmdeskPreview` and call `registerProvider({ id, open })`.
        const previewService = { version: 1, registerProvider: registerPreviewProvider, open: pmdeskPreview }
        try {
          if (typeof ctx.provide === 'function') ctx.provide('pmdeskPreview', previewService)
          else if (typeof ctx.set === 'function') ctx.set('pmdeskPreview', previewService)
          else ctx.pmdeskPreview = previewService
        } catch (error) {
          try { ctx.pmdeskPreview = previewService } catch (inner) { /* host owns the ctx */ }
        }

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
