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
  'generate_prototype',
  'revise_prototype',
  'confirm_prototype',
  'generate_spec',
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
]
