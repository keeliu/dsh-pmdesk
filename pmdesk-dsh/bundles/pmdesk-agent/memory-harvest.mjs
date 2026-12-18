/**
 * Pure helpers for the session harvest listener. No host objects and no model
 * calls in here: everything takes plain data so tests can drive it directly.
 * The one kernel dependency — session quote verification — is injected by the
 * listener (kernel.memoryHarvest.verifySessionQuote) to keep a single source
 * of truth for quote normalization.
 */

/** Unify newlines + trim, mirroring the kernel's quote normalization. */
export function normalizeText(text) {
  return String(text ?? '').replace(/\r\n?/g, '\n').trim()
}

/** Text payload of a message content: plain string or block array. */
export function contentText(content) {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((block) => (block && typeof block === 'object' && typeof block.text === 'string' ? block.text : ''))
      .join('')
  }
  return ''
}

/**
 * Walk raw session events and collect the user/assistant texts that may ground
 * a fact. System messages, injected pmdesk-memory context messages and tool
 * payloads are skipped. turn/start attaches the current turn to each entry.
 */
export function collectTurnTexts(events) {
  const entries = []
  let turn = null
  for (const event of events) {
    if (!event || typeof event !== 'object') continue
    const data = event.data || {}
    if (event.type === 'turn/start') {
      if (Number.isInteger(data.turn)) turn = data.turn
      continue
    }
    if (event.type !== 'user/message' && event.type !== 'assistant/message') continue
    if (event.type === 'user/message' && data.source && data.source.kind && data.source.kind !== 'user') continue
    const message = event.type === 'assistant/message' ? data.message || {} : data
    const text = normalizeText(contentText(message.content))
    if (!text) continue
    entries.push({
      seq: Number(event.seq),
      messageId: message && message.id ? String(message.id) : null,
      role: event.type === 'user/message' ? 'user' : 'assistant',
      turn: Number.isInteger(data.turn) ? data.turn : turn,
      text,
    })
  }
  return entries
}

/** Distillation prompt: strict JSON candidate facts grounded on the transcript. */
export function buildHarvestPrompt(entries) {
  const transcript = entries
    .map((entry, index) => `[${index}] seq=${entry.seq} ${entry.role === 'user' ? '用户' : '助手'}（第 ${entry.turn ?? '?'} 回合）：${entry.text}`)
    .join('\n')
  return [
    '你是需求项目工作台的会话记忆采集器。阅读下面的会话记录，提取值得沉淀为项目记忆的事实候选。',
    '只输出一个 JSON 数组，不要输出任何解释、评论或 Markdown 代码块围栏。每个元素的字段如下：',
    JSON.stringify(
      {
        statement: '一句话事实陈述',
        kind: 'preference（可选：profile|system-index|baseline|integration|design-spec|decision|glossary|preference）',
        factType: 'decided（可选：implemented|decided|constraint|term|preference|assumption|pending）',
        subject: '主语（可省略）',
        predicate: '谓词（可省略）',
        object: '宾语（可省略）',
        scope: 'project（product 表示产品级事实，需 applicationId）',
        applicationId: '应用编号（仅 scope=product 时填）',
        confidence: 0.8,
        quote: '逐字引用原文，必须能在会话记录中连续定位',
        evidence: 'requirement|baseline|code|manual（仅 factType=implemented 时填）',
      },
      null,
      2,
    ),
    '规则：',
    '1. 只提取新的、有信息量的事实；常识、客套、重复已记录内容不要输出。',
    '2. factType=implemented 只用于会话中明确给出证据的事实，evidence 必须是 requirement|baseline|code|manual 之一；分析稿、原型、未上线计划等内容只能标 assumption 或 pending，不得冒充已实现。',
    '3. quote 必须逐字来自会话原文（可去首尾空白），长度足以唯一定位；编造引用会被丢弃。',
    '4. 无法可靠定位来源的内容不要输出。',
    '会话记录：',
    transcript,
  ].join('\n')
}

/**
 * Parse the model output into candidates. Returns { parseable, candidates } —
 * garbage or non-array output is a contract violation, an empty array is a
 * legitimate "nothing to extract".
 */
export function parseCandidateFacts(text) {
  if (typeof text !== 'string') return { parseable: false, candidates: [] }
  let body = text.trim()
  const fence = body.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fence) body = fence[1].trim()
  const start = body.indexOf('[')
  const end = body.lastIndexOf(']')
  if (start === -1 || end === -1 || end <= start) return { parseable: false, candidates: [] }
  let parsed
  try {
    parsed = JSON.parse(body.slice(start, end + 1))
  } catch {
    return { parseable: false, candidates: [] }
  }
  if (!Array.isArray(parsed)) return { parseable: false, candidates: [] }
  const candidates = parsed
    .filter((item) => item && typeof item === 'object' && typeof item.statement === 'string' && item.statement.trim())
    .map((item) => ({
      statement: String(item.statement).trim(),
      kind: String(item.kind || '').trim(),
      factType: String(item.factType || '').trim(),
      subject: item.subject ? String(item.subject).trim() : null,
      predicate: item.predicate ? String(item.predicate).trim() : null,
      object: item.object ? String(item.object).trim() : null,
      scope: String(item.scope || 'project').trim() === 'product' ? 'product' : 'project',
      applicationId: item.applicationId ? String(item.applicationId).trim() : null,
      confidence: Number.isFinite(Number(item.confidence))
        ? Math.min(Math.max(Number(item.confidence), 0), 1)
        : 0.5,
      quote: item.quote ? normalizeText(item.quote) : null,
      evidence: item.evidence ? String(item.evidence).trim() : null,
    }))
  return { parseable: true, candidates }
}

/** Drop candidates that would make the kernel reject the whole batch. */
export function filterUsableCandidates(candidates, allowed) {
  const kindSet = new Set(allowed && Array.isArray(allowed.kinds) ? allowed.kinds : [])
  const typeSet = new Set(allowed && Array.isArray(allowed.factTypes) ? allowed.factTypes : [])
  const evidenceSet = new Set(allowed && Array.isArray(allowed.evidenceTypes) ? allowed.evidenceTypes : [])
  return (candidates || []).filter((candidate) => {
    if (!kindSet.has(candidate.kind)) return false
    if (!typeSet.has(candidate.factType)) return false
    if (candidate.factType === 'implemented' && !evidenceSet.has(candidate.evidence)) return false
    if (candidate.scope === 'product' && !candidate.applicationId) return false
    return true
  })
}

/** First collected message whose text contains the candidate quote. */
export function locateCandidateEntry(entries, candidate, verify) {
  if (!candidate || !candidate.quote || typeof verify !== 'function') return null
  for (const entry of entries) {
    if (verify(candidate.quote, entry.text).ok) return entry
  }
  return null
}

/** Shape a located candidate into the fact payload `proposeFacts` accepts. */
export function candidateToFact(candidate, entry, sessionId) {
  const fact = {
    scope: candidate.scope,
    kind: candidate.kind,
    factType: candidate.factType,
    statement: candidate.statement,
    confidence: candidate.confidence,
    source: {
      type: 'session',
      sessionId: String(sessionId),
      messageId: entry.messageId || null,
      turnId: entry.turn ?? null,
      quote: candidate.quote || null,
    },
  }
  if (candidate.subject) fact.subject = candidate.subject
  if (candidate.predicate) fact.predicate = candidate.predicate
  if (candidate.object) fact.object = candidate.object
  if (candidate.applicationId) fact.applicationId = candidate.applicationId
  if (candidate.factType === 'implemented') fact.source.evidence = candidate.evidence
  return fact
}
