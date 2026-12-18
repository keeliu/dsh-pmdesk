/**
 * Public surface of the pmdesk kernel.
 *
 * Everything here is deterministic: no model calls, no HTTP, no DSH services.
 * The DSH bundles (host plugin, agent plugin) call into these modules; tests
 * call them directly.
 */

export * as db from './server/db.mjs'
export * as core from './server/core.mjs'
export * as repo from './server/repo.mjs'
export * as proposals from './server/services/proposals.mjs'
export * as identity from './server/identity.mjs'
export * as api from './server/api.mjs'
export * as views from './server/views.mjs'
export * as status from './server/services/status.mjs'
export * as milestones from './server/services/milestones.mjs'
export * as priority from './server/services/priority.mjs'
export * as confirm from './server/services/confirm-core.mjs'
export * as batch from './server/services/batch.mjs'
export * as requester from './server/services/requester.mjs'
export * as specTemplate from './server/services/spec-template.mjs'
export * as projects from './server/services/projects.mjs'
export * as workspace from './server/services/workspace.mjs'
export * as iterations from './server/services/iterations.mjs'
export * as iterationSpec from './server/services/iteration-spec.mjs'
export * as deliverables from './server/services/deliverables.mjs'
export * as skills from './server/services/skills.mjs'
export * as zip from './server/services/zip.mjs'
export * as frontmatter from './server/services/frontmatter.mjs'
export * as memory from './server/services/memory.mjs'
export * as memoryFacts from './server/services/memory-facts.mjs'
export * as memoryHarvest from './server/services/memory-harvest.mjs'
export * as featureIndex from './server/services/feature-index.mjs'
export * as impact from './server/services/impact.mjs'
export * as contextPack from './server/services/memory-context.mjs'
export * as actionsList from './server/services/actions-list.mjs'
