/**
 * SKILL.md frontmatter reader.
 *
 * The qoder pack only ships `name` and `description`, but DSH's filesystem
 * provider also understands `whenToUse`; parsing is deliberately tolerant so a
 * hand-written import keeps working when optional keys are absent.
 */

const KEY_LIMIT = 20

function unquote(value) {
  const text = String(value).trim()
  if ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'"))) {
    return text.slice(1, -1).replace(/\\n/g, '\n')
  }
  return text
}

export function parseSkillMarkdown(raw) {
  const text = String(raw || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  if (!text.startsWith('---\n')) {
    return { attributes: {}, content: text, hasFrontmatter: false }
  }
  const end = text.indexOf('\n---', 4)
  if (end < 0) return { attributes: {}, content: text, hasFrontmatter: false }
  const block = text.slice(4, end)
  const attributes = {}
  for (const line of block.split('\n').slice(0, KEY_LIMIT)) {
    if (!line.trim() || /^\s*#/.test(line)) continue
    const match = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line)
    if (!match) continue
    attributes[match[1]] = unquote(match[2])
  }
  let rest = text.slice(end + 4)
  if (rest.startsWith('\n')) rest = rest.slice(1)
  return { attributes, content: rest, hasFrontmatter: true }
}

export function skillMetadata(raw, fallbackName = '') {
  const parsed = parseSkillMarkdown(raw)
  const name = String(parsed.attributes.name || fallbackName || '').trim()
  const description = String(parsed.attributes.description || '').trim()
  const whenToUse = String(parsed.attributes.whenToUse || parsed.attributes.when_to_use || '').trim()
  return {
    name,
    description,
    whenToUse,
    content: parsed.content,
    attributes: parsed.attributes,
    hasFrontmatter: parsed.hasFrontmatter,
  }
}
