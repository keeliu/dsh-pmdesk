/**
 * Deterministic flowchart HTML.
 *
 * The model supplies steps (and branch notes); this module owns the markup so
 * every requirement gets the same self-contained page and the same safety
 * guarantees (no scripts, no external resources). Steps may carry a lane
 * (actor / system), a decision may carry branches, and data nodes get their own
 * tone so business, function and data flows read differently.
 */
const PALETTE = {
  text: '#1f2329',
  muted: '#646a73',
  border: '#dee0e3',
  layer: '#ffffff',
  soft: '#f5f6f7',
  accent: '#3370ff',
  start: '#e8f3ff',
  decision: '#fff7e6',
  end: '#e8f8f0',
  data: '#f0f5ff',
  actor: '#f5f0ff',
  system: '#eefaf7',
}

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

const KINDS = {
  start: { label: '开始', background: PALETTE.start, border: PALETTE.accent },
  step: { label: '步骤', background: PALETTE.layer, border: PALETTE.border },
  decision: { label: '判断', background: PALETTE.decision, border: '#f0b429' },
  end: { label: '结束', background: PALETTE.end, border: '#2ea121' },
  data: { label: '数据', background: PALETTE.data, border: '#7b9cff' },
  actor: { label: '角色', background: PALETTE.actor, border: '#9b7bff' },
  system: { label: '系统', background: PALETTE.system, border: '#2aa78a' },
}

function normalizeBranch(raw) {
  const source = typeof raw === 'string' ? { label: raw } : (raw || {})
  const steps = (Array.isArray(source.steps) ? source.steps : []).map((item) => {
    const step = typeof item === 'string' ? { name: item } : (item || {})
    return { name: String(step.name || step.title || '').trim(), kind: KINDS[step.kind] ? step.kind : 'step' }
  }).filter((step) => step.name)
  return { label: String(source.label || source.branch || '').trim(), steps }
}

export function normalizeFlowchartSteps(raw) {
  const steps = (Array.isArray(raw) ? raw : []).map((item) => {
    const source = typeof item === 'string' ? { name: item } : (item || {})
    const kind = KINDS[source.kind] ? source.kind : 'step'
    return {
      name: String(source.name || source.title || '').trim(),
      kind,
      note: String(source.note || source.branch || '').trim(),
      lane: String(source.lane || source.actor || source.owner || '').trim(),
      branches: (Array.isArray(source.branches) ? source.branches : []).map(normalizeBranch).filter((branch) => branch.label),
    }
  }).filter((step) => step.name)
  return steps
}

function branchGrid(step) {
  if (!step.branches.length) return ''
  const columns = step.branches.map((branch) => {
    const items = branch.steps.length
      ? branch.steps.map((sub) => '<div class="branch-step" data-kind="' + sub.kind + '">'
        + '<span class="branch-kind">' + KINDS[sub.kind].label + '</span>'
        + escapeHtml(sub.name) + '</div>').join('')
      : '<div class="branch-step muted">该分支无后续步骤</div>'
    return '<div class="branch"><div class="branch-label">' + escapeHtml(branch.label) + '</div>' + items + '</div>'
  }).join('')
  return '<div class="branches">' + columns + '</div>'
}

function nodeHtml(step, withArrow) {
  const tone = KINDS[step.kind]
  const lane = step.lane ? '<span class="lane">' + escapeHtml(step.lane) + '</span>' : ''
  const arrow = withArrow ? '<div class="arrow" aria-hidden="true">↓</div>' : ''
  return `<div class="node node-${step.kind}" style="--node-bg:${tone.background};--node-border:${tone.border}">
  <span class="kind">${tone.label}</span>${lane}
  <div class="name">${escapeHtml(step.name)}</div>
  ${step.note ? `<div class="note">${escapeHtml(step.note)}</div>` : ''}
  ${branchGrid(step)}
</div>${arrow}`
}

/** Consecutive steps sharing a lane form one visual band. */
function laneSegments(steps) {
  const segments = []
  for (const step of steps) {
    const lane = step.lane || ''
    const last = segments[segments.length - 1]
    if (last && last.lane === lane) last.steps.push(step)
    else segments.push({ lane, steps: [step] })
  }
  return segments
}

export function renderFlowchartHtml({ title, steps, renderer, skill }) {
  const segments = laneSegments(steps)
  const body = segments.map((segment) => {
    const nodes = segment.steps.map((step, index) => nodeHtml(step, index < segment.steps.length - 1)).join('\n')
    if (!segment.lane) return nodes
    return `<div class="lane-band">
  <div class="lane-title">${escapeHtml(segment.lane)}</div>
  ${nodes}
</div>`
  }).join('\n')
  const meta = [renderer ? `渲染：${escapeHtml(renderer)}` : '', skill ? `技能：${escapeHtml(skill)}` : ''].filter(Boolean).join(' · ')
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title || '流程图')}</title>
<style>
  :root { color-scheme: light; }
  body { margin: 0; padding: 28px 20px 36px; background: ${PALETTE.soft}; color: ${PALETTE.text};
    font-family: -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif; font-size: 14px; line-height: 1.6; }
  main { max-width: 860px; margin: 0 auto; }
  h1 { font-size: 18px; font-weight: 600; margin: 0 0 4px; }
  .meta { color: ${PALETTE.muted}; font-size: 12px; margin-bottom: 20px; }
  .flow { display: flex; flex-direction: column; align-items: stretch; gap: 10px; }
  .node { position: relative; background: var(--node-bg); border: 1px solid var(--node-border);
    border-radius: 8px; padding: 12px 16px; box-shadow: 0 1px 2px rgba(31, 35, 41, .04); }
  .node-decision { border-radius: 12px; }
  .node-actor { border-style: dashed; }
  .kind { display: inline-block; font-size: 11px; color: ${PALETTE.muted}; border: 1px solid ${PALETTE.border};
    border-radius: 10px; padding: 0 6px; margin-bottom: 4px; background: ${PALETTE.layer}; }
  .lane { display: inline-block; font-size: 11px; color: ${PALETTE.muted}; margin-left: 6px; }
  .name { font-weight: 600; }
  .note { color: ${PALETTE.muted}; font-size: 12px; margin-top: 4px; }
  .arrow { text-align: center; color: ${PALETTE.border}; font-size: 18px; line-height: 24px; }
  .lane-band { border-left: 3px solid ${PALETTE.border}; padding-left: 14px; display: flex; flex-direction: column; }
  .lane-title { font-size: 12px; color: ${PALETTE.muted}; margin-bottom: 6px; }
  .branches { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 10px; margin-top: 10px; }
  .branch { border: 1px dashed ${PALETTE.border}; border-radius: 8px; padding: 8px 10px; background: ${PALETTE.layer}; }
  .branch-label { font-size: 12px; color: ${PALETTE.muted}; margin-bottom: 6px; }
  .branch-step { font-size: 12px; padding: 4px 0; border-bottom: 1px dashed ${PALETTE.border}; }
  .branch-step:last-child { border-bottom: 0; }
  .branch-kind { font-size: 10px; color: ${PALETTE.muted}; margin-right: 6px; }
  .muted { color: ${PALETTE.muted}; }
  footer { max-width: 860px; margin: 20px auto 0; color: ${PALETTE.muted}; font-size: 12px; }
</style>
</head>
<body>
<main>
  <h1>${escapeHtml(title || '流程图')}</h1>
  <div class="meta">${meta || '自包含 HTML · 无脚本 · 无外部资源'}</div>
  <div class="flow">
${body}
  </div>
</main>
<footer>${meta ? `${meta} · ` : ''}自包含 HTML · 无脚本 · 无外部资源</footer>
</body>
</html>`
}
