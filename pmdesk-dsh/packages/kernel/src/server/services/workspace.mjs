/**
 * The one workspace root every requirement session, artifact and preview uses.
 *
 * The project stores the directory the user bound (`projects.workspace_path`).
 * Older projects and freshly created ones (before the row exists) fall back to
 * `<dataRoot>/projects/<id>`. Legacy data created before this change lives in
 * that fallback directory; the first access copies missing files across
 * without touching the old tree.
 */
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { all, dataRoot, get, logEvent } from '../db.mjs'

export const WORKSPACE_DIRS = ['requirements', '项目画像', '产品基线', '设计规范', '应用管理']

const migrated = new Set()

export function legacyWorkspaceRoot(projectId) {
  return path.join(dataRoot, 'projects', String(projectId))
}

function rowWorkspace(projectId) {
  try {
    const row = get('SELECT workspace_path FROM projects WHERE id = ?', projectId)
    return row && row.workspace_path ? path.resolve(row.workspace_path) : ''
  } catch {
    return ''
  }
}

function ensureDirs(root) {
  for (const dir of WORKSPACE_DIRS) {
    fs.mkdirSync(path.join(root, dir), { recursive: true })
  }
}

function copyMissing(projectId, from, to) {
  if (!from || !to || path.resolve(from) === path.resolve(to)) return 0
  if (!fs.existsSync(from)) return 0
  let copied = 0
  const walk = (relative) => {
    const source = path.join(from, relative)
    for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
      if (entry.name === '.dsh') continue
      const next = relative ? path.join(relative, entry.name) : entry.name
      const target = path.join(to, next)
      if (entry.isDirectory()) {
        walk(next)
        continue
      }
      if (!entry.isFile() || fs.existsSync(target)) continue
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.copyFileSync(path.join(from, next), target)
      copied += 1
    }
  }
  try {
    walk('')
  } catch {
    return copied
  }
  return copied
}

/** Resolve, create and (once per process) migrate a project's workspace root. */
export function projectWorkspaceRoot(projectId) {
  const root = rowWorkspace(projectId) || legacyWorkspaceRoot(projectId)
  ensureDirs(root)
  if (migrated.has(String(projectId))) return root
  migrated.add(String(projectId))
  const legacy = legacyWorkspaceRoot(projectId)
  if (path.resolve(root) === path.resolve(legacy)) return root
  const copied = copyMissing(projectId, legacy, root)
  if (copied > 0) {
    try {
      logEvent({
        projectId,
        requirementId: null,
        type: 'workspace-migrated',
        message: `已从旧数据目录复制 ${copied} 个文件到项目工作区`,
        payload: { root, legacy, copied },
        actorId: null,
      })
    } catch {
      /* migration must never block artifact reads */
    }
  }
  return root
}

/**
 * Session ids embed the workspace so a resumed session can never silently keep
 * writing into the directory it was created in before the workspace moved.
 * The legacy directory keeps the bare id; any custom workspace gets a stable
 * short hash of its resolved path.
 */
export function workspaceSessionSuffix(projectId) {
  const root = projectWorkspaceRoot(projectId)
  if (path.resolve(root) === path.resolve(legacyWorkspaceRoot(projectId))) return ''
  const digest = createHash('sha1').update(path.resolve(root).toLowerCase(), 'utf8').digest('hex').slice(0, 8)
  return `-ws-${digest}`
}

/** The one session id a requirement's conversation uses. */
export function sessionIdForRequirement(projectId, requirementId) {
  return `pmdesk-${requirementId}${workspaceSessionSuffix(projectId)}`
}

/** The project-level session shared by memory upkeep and the knowledge base. */
export function sessionIdForProject(projectId) {
  return `pmdesk-project-${projectId}${workspaceSessionSuffix(projectId)}`
}

/** Every project that has a stored workspace (used by diagnostics and tests). */
export function workspaceProjects() {
  return all("SELECT id, workspace_path FROM projects WHERE workspace_path IS NOT NULL AND workspace_path <> ''")
}
