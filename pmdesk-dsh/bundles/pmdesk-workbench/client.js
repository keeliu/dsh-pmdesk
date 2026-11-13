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
    const { useState, useEffect, useCallback } = React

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

    const C = {
      bg: 'var(--dsw-alias-bg-base)',
      layer1: 'var(--dsw-alias-bg-layer-1)',
      layer2: 'var(--dsw-alias-bg-layer-2)',
      border: 'var(--dsw-alias-border-l1)',
      border2: 'var(--dsw-alias-border-l2)',
      brand: 'var(--dsw-alias-brand-primary)',
      text: 'var(--dsw-alias-label-primary)',
      sub: 'var(--dsw-alias-label-secondary)',
      err: 'var(--dsw-alias-state-error-primary)',
      ok: 'var(--dsw-alias-state-success-primary)',
      warn: 'var(--dsw-alias-state-warn-primary)',
      idle: 'var(--dsw-alias-state-idle-primary)',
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
      borderRadius: 1,
      padding: 12,
    }

    const label = { fontSize: 12, color: C.sub, marginBottom: 4, display: 'block' }

    function Btn(props) {
      const { children, onClick, disabled, tone, title, busy } = props
      const color = tone === 'primary' ? C.brand : tone === 'danger' ? C.err : C.text
      return h(
        'button',
        {
          type: 'button',
          title,
          disabled: disabled || busy,
          onClick,
          style: {
            fontSize: 12,
            padding: '4px 10px',
            borderRadius: 10,
            border: '1px solid ' + (tone === 'primary' ? C.brand : C.border2),
            background: tone === 'primary' ? C.brand : 'transparent',
            color: tone === 'primary' ? '#fff' : color,
            cursor: disabled || busy ? 'not-allowed' : 'pointer',
            opacity: disabled ? 0.5 : 1,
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
            fontSize: 11,
            padding: '1px 8px',
            borderRadius: 999,
            border: '1px solid ' + tone,
            color: tone,
            whiteSpace: 'nowrap',
          },
        },
        props.children,
      )
    }

    function Section(props) {
      return h('section', { style: { marginBottom: 16 } }, [
        h('h3', { key: 'title', style: { fontSize: 13, margin: '0 0 8px', color: C.text } }, props.title),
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
            border: '1px solid ' + (tone === 'error' ? C.err : C.border2),
            color: tone === 'error' ? C.err : C.text,
            background: C.layer2,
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

    function ClarifyForm({ requirement, onDone, onError }) {
      const initial = requirement.clarification_json || {}
      const requester = requirement.requester_json || {}
      const [form, setForm] = useState({
        roles: initial.roles || '',
        goal: initial.goal || '',
        scope: initial.scope || '',
        boundary: initial.boundary || '',
        acceptance: initial.acceptance || '',
        enterprise: requester.enterprise || '',
        department: requester.department || '',
        name: requester.name || '',
        level: requester.level || '',
        involvedApps: (requirement.involved_apps_json || []).map((item) => item.name || item).join(','),
      })
      const [busy, setBusy] = useState(false)
      const set = (key) => (event) => setForm((prev) => ({ ...prev, [key]: event.target.value }))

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
          onDone()
        } catch (error) {
          onError(error.message)
        } finally {
          setBusy(false)
        }
      }

      return h('div', { style: { display: 'grid', gap: 8 } }, [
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
      const [preview, setPreview] = useState(null)
      const [error, setError] = useState('')
      if (data.error) return h(Notice, { text: data.error, tone: 'error' })
      if (!data.data) return h('div', { style: { color: C.sub } }, '加载中…')
      const view = data.data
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
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } }, [
        h('div', { key: 'counts', style: { fontSize: 12, color: C.sub } },
          '原型 ' + view.counts.prototype + ' · 说明书 ' + view.counts.spec + ' · 流程图 ' + view.counts.flowchart),
        error ? h(Notice, { key: 'e', text: error, tone: 'error' }) : null,
        h('div', { key: 'items', style: { display: 'flex', flexDirection: 'column', gap: 4 } }, view.items.map((item) =>
          h('div', { key: item.id, style: { fontSize: 12, display: 'flex', gap: 8, alignItems: 'center' } }, [
            h(Chip, { key: 'k', tone: C.idle }, item.kind),
            h('code', { key: 'c', style: { color: C.sub } }, item.code || '未编号'),
            h('span', { key: 't', style: { flex: 1 } }, item.title + ' · V' + item.version + ' · ' + item.status),
            item.kind === 'spec' ? h(Btn, { key: 'v', onClick: () => openSpec(item) }, '预览') : null,
          ]),
        )),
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

    function TabPanels({ tab, projectId, onPick }) {
      if (!projectId) return h(Notice, { text: '先选择一个项目', tone: 'warn' })
      if (tab === 'overview') return h(OverviewPanel, { projectId })
      if (tab === 'pool') return h(PoolPanel, { projectId, onPick })
      if (tab === 'tracking') return h(TrackingPanel, { projectId })
      if (tab === 'knowledge') return h(KnowledgePanel, { projectId })
      if (tab === 'iterations') return h(IterationsPanel, { projectId })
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
    function RequirementWorkspace({ requirementId, role, setRole }) {
      const detail = useApi(requirementId ? '/requirements/' + requirementId : '')
      const projectId = detail.data && detail.data.project ? detail.data.project.id : ''
      const iterations = useApi(projectId ? '/projects/' + projectId + '/iterations' : '')
      const [notice, setNotice] = useState(null)
      const [busy, setBusy] = useState('')
      const [tab, setTab] = useState('req')
      const [artifactsBusy, setArtifactsBusy] = useState('')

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

      return h(
        'div',
        {
          style: {
            height: '100%',
            minHeight: 0,
            overflow: 'auto',
            background: C.bg,
            color: C.text,
            fontSize: 13,
            padding: 16,
          },
        },
        [
          h(
            'div',
            { key: 'right', style: { minWidth: 0 } },
            [
              notice ? h(Notice, { key: 'notice', text: notice.text, tone: notice.tone, onClose: () => setNotice(null) }) : null,
              h(TabBar, { key: 'tabs', tab, setTab }),
              tab !== 'req'
                ? h(TabPanels, {
                    key: 'panels',
                    tab,
                    projectId,
                    onPick: () => setNotice({ text: '请在侧栏 Pmdesk 导航器里打开其它需求。', tone: 'ok' }),
                  })
                : !requirementId
                ? h('div', { key: 'empty', style: { color: C.sub } }, '从左侧选择一个需求，或先登记一条。')
                : detail.error
                  ? h(Notice, { key: 'err', text: detail.error, tone: 'error' })
                  : !requirement
                    ? h('div', { key: 'loading', style: { color: C.sub } }, '加载中…')
                    : h('div', { key: 'body', style: { display: 'flex', flexDirection: 'column', gap: 16 } }, [
                        h('header', { key: 'head' }, [
                          h('div', { key: 'line', style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } }, [
                            h('code', { key: 'code', style: { fontSize: 12, color: C.sub } }, requirement.code || '未编号'),
                            h(Chip, { key: 'status', tone: statusTone(requirement.status) }, requirement.status),
                            requirement.stall_since ? h(Chip, { key: 'stall', tone: C.warn }, '停滞') : null,
                            h('span', { key: 'cost', style: { fontSize: 11, color: C.sub, marginLeft: 'auto' } }, '累计成本 $' + Number((data.cost || {}).cost_usd || 0).toFixed(4)),
                          ]),
                          h('h2', { key: 'title', style: { fontSize: 18, margin: '6px 0' } }, requirement.title),
                          h('div', { key: 'ops', style: { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' } }, [
                            h('span', { key: 'hint', style: { fontSize: 11, color: C.sub } }, '左侧对话是唯一修改入口；产物只读。'),
                            h(Btn, { key: 'refresh', onClick: refreshAll }, '刷新'),
                            h('span', { key: 'rolel', style: { fontSize: 11, color: C.sub, marginLeft: 'auto' } }, '当前身份'),
                            h(
                              'select',
                              {
                                key: 'role',
                                value: role,
                                onChange: (event) => {
                                  setRole(event.target.value)
                                  setNotice({ text: '身份切换为 ' + event.target.value + '（权限由内核校验）', tone: 'ok' })
                                },
                                style: {
                                  fontSize: 11,
                                  padding: 4,
                                  borderRadius: 6,
                                  border: '1px solid ' + C.border2,
                                  background: C.bg,
                                  color: C.text,
                                },
                              },
                              ['pm', 'reviewer', 'developer', 'admin'].map((item) => h('option', { key: item, value: item }, item)),
                            ),
                          ]),
                        ]),
                        h(Section, { key: 'gaps', title: '澄清缺口' }, [
                          gapLabels.length
                            ? h('div', { key: 'chips', style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
                                gapLabels.map((item) => h(Chip, { key: item, tone: C.warn }, item)))
                            : h('div', { key: 'ok', style: { color: C.ok, fontSize: 12 } }, '澄清清单已齐全，可以确认入池。'),
                        ]),
                        h(Section, { key: 'clarify', title: '澄清信息（提交后立即写入）' }, [
                          h(ClarifyForm, {
                            key: 'form',
                            requirement,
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
                        h(Section, { key: 'stage-actions', title: '阶段动作（分析 / 原型 / 说明书 / 评审 / 变更 / 排期）' }, [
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
            ],
          ),
        ],
      )
    }

    // In-session workbench: mounted inside a requirement's conversation.
    function RequirementView({ sessionId }) {
      const bound = useApi(sessionId ? '/sessions/' + encodeURIComponent(sessionId) + '/requirement' : '')
      const [role, setRole] = useState('pm')
      const data = bound.data

      if (bound.error) {
        return h(
          'div',
          { style: { padding: 20, background: C.bg, color: C.text, height: '100%', overflow: 'auto' } },
          [
            h('div', { key: 't', style: { fontSize: 15, fontWeight: 600 } }, 'Pmdesk 工作台'),
            h('div', { key: 's', style: { color: C.sub, fontSize: 12, marginTop: 8 } }, '当前会话还没有绑定需求。'),
            h(
              'div',
              { key: 'h', style: { color: C.sub, fontSize: 12, marginTop: 6 } },
              '打开侧栏的 “Pmdesk” 导航器，选择或登记一条需求，就会打开它的需求会话，再切回本视图即可。',
            ),
          ],
        )
      }
      if (!data) {
        return h('div', { style: { padding: 20, color: C.sub, fontSize: 12 } }, '加载中…')
      }
      return h(RequirementWorkspace, {
        key: data.requirementId,
        requirementId: data.requirementId,
        role,
        setRole,
      })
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

        ctx.slots.inject('main', () =>
          ctx.slots.register({ name: 'main', key: PANEL_ID, label: 'Pmdesk' }, Navigator),
        )
        ctx.slots.inject('sidebar.panellist', () =>
          ctx.slots.register({ name: 'sidebar.panellist', id: PANEL_ID, order: 20, label: 'Pmdesk' }, Icon),
        )
        ctx.slots.inject('conversation.view', () =>
          ctx.slots.register({ name: 'conversation.view', id: PANEL_ID, order: 20, label: 'Pmdesk' }, RequirementView),
        )
        ctx.slots.inject('tool.call.toolview', () =>
          ctx.slots.register({ name: 'tool.call.toolview', key: 'pmdesk_propose_action' }, ProposalToolView),
        )
      },
    }
  },
})
