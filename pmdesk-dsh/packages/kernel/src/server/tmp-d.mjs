import fs from 'node:fs'
const p = 'api.mjs'
let t = fs.readFileSync(p, 'utf8')
t = t.replace("    clarification: requirement.clarification || {},", "    levels: { level: requirement.level || 'story', parentId: requirement.parent_requirement_id || null },\n    status: { id: requirement.status_id || null, stage: statusStage(requirement.status) },\n    submitter: {\n      enterprise: requirement.submit_enterprise || '',\n      department: requirement.submit_department || '',\n      name: requirement.submitter_name || '',\n      position: requirement.submitter_position || '',\n      submittedAt: requirement.submitted_at || null,\n      stakeholderId: requirement.submitter_stakeholder_id || null,\n    },\n    roles: requirement.roles || {},\n    functions: requirement.functions || [],\n    functionDocs: requirement.functionDocs || [],\n    clarification: requirement.clarification || {},")
fs.writeFileSync(p, t)
console.log('patched dossier')
