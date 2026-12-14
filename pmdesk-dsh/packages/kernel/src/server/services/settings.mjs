/**
 * Settings center: twenty-one keys across nine sections, stored as
 * `<scope>::<key>` in the legacy `settings` table so the old web app keeps
 * working. Reads fall back from project scope to global scope to defaults.
 */
import { get, run, now, all } from '../db.mjs'
import { audit } from '../db.mjs'

export const SETTINGS_SECTIONS = [
  { id: 'project', label: '项目信息' },
  { id: 'people', label: '人员与角色' },
  { id: 'statuses', label: '状态字典' },
  { id: 'skills', label: '技能管理' },
  { id: 'model', label: '模型与凭据' },
  { id: 'audit', label: '审计' },
  { id: 'outputs', label: '输出策略' },
  { id: 'update', label: '版本与更新' },
  { id: 'danger', label: '危险操作' },
]

export const SETTING_DEFAULTS = {
  'project.name': '',
  'project.ownerOrg': '',
  'project.timezone': 'Asia/Shanghai',
  'people.requireMember': true,
  'people.autoRegister': true,
  'statuses.enabled': true,
  'skills.autoBind': true,
  'skills.allowImport': true,
  'model.provider': '',
  'model.name': '',
  'model.reasoningEffort': '',
  'model.byStage': {},
  'audit.retentionDays': 365,
  'outputs.syncOnConfirm': true,
  'outputs.keepHistory': true,
  'outputs.autoPreview': true,
  'update.remoteUrl': 'https://github.com/keeliu/dsh-pmdesk.git',
  'update.remoteBranch': 'main',
  'danger.allowReopen': true,
  'danger.allowArchive': true,
  'danger.confirmText': '确认执行',
}

export const SETTING_KEYS = Object.keys(SETTING_DEFAULTS)

function fail(status, message, code) {
  const error = new Error(message)
  error.statusCode = status
  error.code = code
  throw error
}

export function scopeKey(scope) {
  return scope && scope !== 'global' ? scope : 'global'
}

export function readSetting(scope, key) {
  const row = get('SELECT value FROM settings WHERE key = ?', `${scopeKey(scope)}::${key}`)
  if (row) {
    try { return JSON.parse(row.value) } catch { return row.value }
  }
  return undefined
}

export function getSettings(scope) {
  const values = {}
  for (const key of SETTING_KEYS) {
    const projectValue = readSetting(scope, key)
    const globalValue = scope === 'global' ? undefined : readSetting('global', key)
    values[key] = projectValue !== undefined ? projectValue : (globalValue !== undefined ? globalValue : SETTING_DEFAULTS[key])
  }
  return { scope: scopeKey(scope), values, sections: SETTINGS_SECTIONS, keys: SETTING_KEYS }
}

export function setSettings(scope, patch = {}, actor, role, options = {}) {
  const isGlobal = scope === 'global'
  if (role !== 'admin' && !(role === 'pm' && !isGlobal)) {
    fail(403, isGlobal ? '全局设置只有管理员可以修改' : '只有产品经理或管理员可以修改项目设置', 'SETTINGS_FORBIDDEN')
  }
  const dangerous = Object.entries(patch).filter(([key, value]) => key.startsWith('danger.') && value === true)
  if (dangerous.length && String(options.confirm || '').trim() !== '确认') {
    fail(400, '危险操作需要二次确认：请在弹窗中确认后再保存', 'SETTINGS_CONFIRM_REQUIRED', { keys: dangerous.map(([key]) => key) })
  }
  const unknown = Object.keys(patch).filter((key) => !SETTING_KEYS.includes(key))
  if (unknown.length) fail(400, `未知设置项：${unknown.join(', ')}`, 'SETTINGS_KEY_UNKNOWN', { unknown })
  const timestamp = now()
  const changed = []
  for (const [key, value] of Object.entries(patch)) {
    const before = readSetting(scope, key)
    run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      `${scopeKey(scope)}::${key}`, JSON.stringify(value))
    changed.push({ key, before, after: key.startsWith('model.') ? '已更新' : value })
  }
  audit({
    projectId: String(scope).startsWith('project:') ? String(scope).slice(8) : null,
    userId: actor?.id, action: 'settings.update', objectType: 'settings', objectId: scopeKey(scope),
    before: Object.fromEntries(changed.map((item) => [item.key, item.before])),
    after: Object.fromEntries(changed.map((item) => [item.key, item.after])),
  })
  return getSettings(scope)
}

/** Every stored key, used by the settings UI to show overrides. */
export function listOverrides(scope) {
  return all('SELECT key, value FROM settings WHERE key LIKE ? ORDER BY key', `${scopeKey(scope)}::%`).map((row) => ({
    key: row.key.split('::')[1],
    value: (() => { try { return JSON.parse(row.value) } catch { return row.value } })(),
  }))
}
