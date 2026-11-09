/**
 * W0-S3 spike: the Pmdesk workbench page inside the Harness main panel.
 *
 * Proves three things the refactor depends on:
 *   1. a third-party plugin can claim its own `main` key and a sidebar entry;
 *   2. a plain-JS client module (no build step) can render React in that slot;
 *   3. the page can read a same-origin Host route and inherit host theme tokens.
 *
 * Visible copy is intentionally technical: this page is a probe, not the product UI.
 */

window.__ModuleLoader__.load({
  id: '@local/pmdesk-spike-ui',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useState } = React

    const PANEL_ID = 'pmdesk'
    const ENDPOINT = '/pmdesk-spike/env'

    const S = {
      page: {
        height: '100%',
        overflow: 'auto',
        boxSizing: 'border-box',
        padding: '28px 32px 40px',
        background: 'var(--dsw-alias-bg-base)',
        color: 'var(--dsw-alias-label-primary)',
        font: '14px/1.6 "Segoe UI", "Microsoft YaHei", system-ui, sans-serif',
      },
      header: {
        display: 'flex',
        alignItems: 'flex-start',
        justifyContent: 'space-between',
        gap: 16,
        marginBottom: 20,
      },
      title: { margin: 0, fontSize: 20, fontWeight: 600, letterSpacing: '0.2px' },
      subtitle: { margin: '4px 0 0', fontSize: 13, color: 'var(--dsw-alias-label-secondary)' },
      card: {
        background: 'var(--dsw-alias-bg-layer-1)',
        border: '1px solid var(--dsw-alias-border-l1)',
        borderRadius: 10,
        padding: '14px 18px',
        marginBottom: 14,
      },
      cardTitle: { margin: '0 0 10px', fontSize: 13, fontWeight: 600, color: 'var(--dsw-alias-label-secondary)' },
      row: { display: 'grid', gridTemplateColumns: '180px 1fr', gap: 10, padding: '3px 0' },
      key: { fontSize: 13, color: 'var(--dsw-alias-label-secondary)' },
      value: { fontFamily: 'ui-monospace, Consolas, monospace', fontSize: 12.5, wordBreak: 'break-all' },
      button: {
        border: '1px solid var(--dsw-alias-border-l2)',
        background: 'var(--dsw-alias-bg-layer-1)',
        color: 'var(--dsw-alias-label-primary)',
        borderRadius: 8,
        padding: '6px 14px',
        fontSize: 13,
        cursor: 'pointer',
      },
      pill: {
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        borderRadius: 999,
        padding: '2px 10px',
        fontSize: 12,
        border: '1px solid var(--dsw-alias-border-l1)',
      },
      dot: { width: 7, height: 7, borderRadius: '50%' },
      error: { color: 'var(--dsw-alias-state-error-primary)' },
    }

    function Fact({ label, value }) {
      return h('div', { style: S.row }, h('span', { style: S.key }, label), h('span', { style: S.value }, value))
    }

    function StatusPill({ ok, text }) {
      const color = ok ? 'var(--dsw-alias-state-success-primary)' : 'var(--dsw-alias-state-error-primary)'
      return h(
        'span',
        { style: { ...S.pill, color } },
        h('span', { style: { ...S.dot, background: color } }),
        text,
      )
    }

    function ProbePage() {
      const [state, setState] = useState({ status: 'loading' })

      const load = useCallback(() => {
        setState({ status: 'loading' })
        fetch(ENDPOINT, { credentials: 'include', cache: 'no-store' })
          .then((response) => (response.ok ? response.json() : Promise.reject(new Error(`HTTP ${response.status}`))))
          .then((json) => setState({ status: 'ready', json }))
          .catch((error) => setState({ status: 'error', message: String((error && error.message) || error) }))
      }, [])

      useEffect(() => {
        let alive = true
        setState({ status: 'loading' })
        fetch(ENDPOINT, { credentials: 'include', cache: 'no-store' })
          .then((response) => (response.ok ? response.json() : Promise.reject(new Error(`HTTP ${response.status}`))))
          .then((json) => {
            if (alive) setState({ status: 'ready', json })
          })
          .catch((error) => {
            if (alive) setState({ status: 'error', message: String((error && error.message) || error) })
          })
        return () => {
          alive = false
        }
      }, [])

      const data = state.status === 'ready' ? state.json : undefined
      const sqlite = data && data.nodeSqlite
      const storage = data && data.storage

      return h(
        'div',
        { style: S.page },
        h(
          'div',
          { style: S.header },
          h(
            'div',
            null,
            h('h1', { style: S.title }, 'Pmdesk 工作台 · W0 探针'),
            h('p', { style: S.subtitle }, '验证宿主运行时、页面装载与同源数据通道；不写入任何业务数据。'),
          ),
          h('button', { type: 'button', style: S.button, onClick: load }, '重新探测'),
        ),

        state.status === 'error'
          ? h('div', { style: { ...S.card, ...S.error } }, `探测失败：${state.message}`)
          : null,

        h(
          'div',
          { style: S.card },
          h('p', { style: S.cardTitle }, '宿主运行时'),
          data
            ? h(
                React.Fragment,
                null,
                h(Fact, { label: 'Node', value: data.runtime.node }),
                h(Fact, { label: 'Platform', value: `${data.runtime.platform} / ${data.runtime.arch}` }),
                h(Fact, { label: 'Host cwd', value: data.runtime.cwd }),
                h(Fact, { label: 'Probe time', value: data.at }),
              )
            : h('span', { style: S.key }, state.status === 'loading' ? '探测中…' : '无数据'),
        ),

        h(
          'div',
          { style: S.card },
          h('p', { style: S.cardTitle }, 'node:sqlite'),
          sqlite
            ? h(
                React.Fragment,
                null,
                h('div', null, h(StatusPill, { ok: sqlite.ok, text: sqlite.ok ? 'DatabaseSync 可用' : '不可用' })),
                h(Fact, { label: 'Round trip', value: String(sqlite.roundTrip) }),
                h(Fact, { label: 'Elapsed', value: `${sqlite.ms} ms` }),
                sqlite.error ? h(Fact, { label: 'Error', value: sqlite.error }) : null,
              )
            : h('span', { style: S.key }, '探测中…'),
        ),

        h(
          'div',
          { style: S.card },
          h('p', { style: S.cardTitle }, 'storage 后端'),
          storage && storage.ok
            ? h(
                React.Fragment,
                null,
                h(
                  'div',
                  { style: S.row },
                  h('span', { style: S.key }, 'Backends'),
                  h(
                    'span',
                    { style: S.value },
                    storage.backends.map((entry) => `${entry.name}${entry.hasKv ? ' (kv)' : ''}`).join(', ') || 'none',
                  ),
                ),
                h(Fact, {
                  label: 'KV round trip',
                  value: storage.kv ? JSON.stringify(storage.kv.loaded.global) : 'not opened',
                }),
              )
            : h('span', { style: S.key }, storage ? storage.error || '不可用' : '探测中…'),
        ),
      )
    }

    function WorkbenchIcon({ size = 16 }) {
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.6,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': true,
        },
        h('rect', { x: 3, y: 4, width: 18, height: 16, rx: 2.5 }),
        h('path', { d: 'M3 9h18' }),
        h('path', { d: 'M7.5 13h5M7.5 16.5h8' }),
      )
    }

    function ProbeToolView(props) {
      const phase = props.phase
      const block = (props.block || {})
      const body =
        phase === 'result'
          ? JSON.stringify(block).slice(0, 600)
          : JSON.stringify(block.arguments ?? block).slice(0, 600)
      return h(
        'div',
        { style: S.card },
        h('p', { style: S.cardTitle }, `Pmdesk proposal card · ${props.toolName} · ${phase}`),
        h('pre', { style: { ...S.value, margin: 0, whiteSpace: 'pre-wrap' } }, body),
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID }, ProbePage))
        ctx.slots.inject('sidebar.panellist', () =>
          ctx.slots.register({ name: 'sidebar.panellist', id: PANEL_ID, order: 20, label: 'Pmdesk' }, WorkbenchIcon),
        )
        ctx.slots.inject('tool.call.toolview', () =>
          ctx.slots.register({ name: 'tool.call.toolview', key: 'pmdesk_probe_action' }, ProbeToolView),
        )
      },
    }
  },
})
