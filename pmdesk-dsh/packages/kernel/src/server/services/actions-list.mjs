/**
 * The closed action list (OpenSpec `ai-orchestration`).
 *
 * Kept in its own module so the repository layer can validate an action name
 * without importing the handler registry (which imports the repository).
 */
export const ACTION_NAMES = [
  'update_clarification',
  'confirm_requirement',
  'generate_analysis',
  'update_analysis',
  'generate_flowchart',
  'generate_prototype',
  'revise_prototype',
  'confirm_prototype',
  'generate_spec',
  'run_spec_quality',
  'publish_spec',
  'start_review',
  'add_annotation',
  'close_suggestion',
  'request_change',
  'advance_status',
  'schedule',
  'link_related',
  'create_project',
  'create_iteration',
  'assign_iteration',
  'export_deliverable',
  'publish_baseline',
  'generate_memory_doc',
  'propose_memory_facts',
  'publish_wiki_pages',
  'request_wiki_compile',
  'save_wiki_drafts',
  'archive_wiki_page',
]

/** Project memory kinds and the skill whose evidence unlocks them. */
export const MEMORY_SKILLS = {
  profile: ['prd-profile'],
  baseline: ['pmdesk-baseline'],
  'design-spec': ['prd-design-spec'],
}
