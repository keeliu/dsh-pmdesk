/**
 * Adapter for the host `permissionPresets` service.
 *
 * The service is composed from the host presets table and exposes
 * `names`, `optionOf(name)`, `current(events)`, `defaultPreset` and
 * `set(session, name)`. This module keeps every call in one place so the
 * routes never hand a session id where a Session is expected.
 */

export const PERMISSION_LABELS = Object.freeze({
  'read-only': Object.freeze({
    label: '仅可查看',
    description: '只能读取项目资料与产物，不改文件、不执行命令。',
    risk: 'none',
  }),
  'workspace-write': Object.freeze({
    label: '工作区内修改',
    description: '可改动当前项目工作区内的文件；工作区外目录与危险命令仍受限。',
    risk: 'medium',
  }),
  'danger-full-access': Object.freeze({
    label: '完全权限',
    description: '不限制目录与命令，仅在可信会话中临时启用。',
    risk: 'high',
    confirm: true,
  }),
})

const FALLBACK_NAMES = Object.keys(PERMISSION_LABELS)

/**
 * Resolve the host PermissionPresets service only. Agent presets are a separate
 * registry: treating one as the other writes a sandbox mode where the host
 * expects a composition id, which then fails on session resume.
 */
export function serviceOf(ctx) {
  if (!ctx) return null
  try {
    const service = typeof ctx.get === 'function' ? ctx.get('permissionPresets') : ctx.permissionPresets
    if (service) return service
  } catch {
    /* the property may be guarded by inject() in some builds */
  }
  try {
    if (ctx.permissionPresets) return ctx.permissionPresets
  } catch {
    /* absent in this host build */
  }
  return null
}

function failure(message, statusCode, code, detail) {
  const error = new Error(message)
  error.statusCode = statusCode
  error.code = code
  if (detail) error.detail = detail
  return error
}

/** Build the client catalogue: host order first, Chinese labels for known keys. */
export function catalog(service) {
  let names = []
  try {
    if (service && service.names && typeof service.names.length === 'number') {
      names = Array.from(service.names).filter((name) => typeof name === 'string' && name)
    }
  } catch {
    names = []
  }
  if (!names.length) names = FALLBACK_NAMES.slice()
  return names.map((name) => {
    let option = null
    try {
      if (service && typeof service.optionOf === 'function') option = service.optionOf(name)
    } catch {
      option = null
    }
    const known = PERMISSION_LABELS[name] || null
    return {
      id: name,
      label: (known && known.label) || (option && option.name) || name,
      description: (known && known.description) || (option && option.description) || '',
      risk: (known && known.risk) || 'unknown',
      confirm: Boolean(known && known.confirm),
    }
  })
}

/** The session's effective preset, derived from its durable events. */
export function currentPreset(service, session) {
  if (!service || typeof service.current !== 'function' || !session || !session.events) return null
  try {
    const value = service.current(session.events)
    return value ? String(value) : null
  } catch {
    return null
  }
}

/** The host default preset (the settings value, or the composition default). */
export function defaultPreset(service) {
  if (!service) return null
  try {
    const value = service.defaultPreset
    return value ? String(value) : null
  } catch {
    return null
  }
}

/** Write one preset through the host service; every failure carries a stable code. */
export async function applyPreset(service, session, name) {
  if (!service || typeof service.set !== 'function') {
    throw failure('当前宿主未提供权限切换能力', 501, 'PERMISSION_UNSUPPORTED')
  }
  if (!session) {
    throw failure('会话尚未建立，无法切换权限', 409, 'PERMISSION_SESSION_MISSING')
  }
  try {
    await service.set(session, name)
    return true
  } catch (error) {
    const detail = String((error && error.message) || error || '未知错误')
    if (/unknown preset/i.test(detail)) {
      throw failure('未知权限档位：' + name, 400, 'PERMISSION_UNKNOWN_PRESET', detail)
    }
    throw failure('权限切换失败：' + detail, 500, 'PERMISSION_SET_FAILED', detail)
  }
}
