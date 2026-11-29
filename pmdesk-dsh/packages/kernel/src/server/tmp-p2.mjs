import fs from 'node:fs'
let c = fs.readFileSync('core.mjs', 'utf8')
c = c.replace("    milestones: r.milestones_json ? normalizeMilestones(r.milestones_json) : null", `    milestones: r.milestones_json ? normalizeMilestones(r.milestones_json) : null,
    level: r.level || 'story',
    parentId: r.parent_requirement_id || null,
    roles: parseJson(r.roles_json, {}),
    analysisFields: parseJson(r.analysis_fields_json, {}),
    functions: parseJson(r.analysis_fields_json, {}).functions || [],
    submitter: {
      enterprise: r.submit_enterprise || '',
      department: r.submit_department || '',
      name: r.submitter_name || '',
      position: r.submitter_position || '',
      submittedAt: r.submitted_at || null,
      stakeholderId: r.submitter_stakeholder_id || null,
    },`)
fs.writeFileSync('core.mjs', c)

let a = fs.readFileSync('api.mjs', 'utf8')
a = a.replace("    functionDocs: requirement.functionDocs || [],", "    functionDocs: all('SELECT * FROM function_docs WHERE requirement_id = ? ORDER BY created_at ASC', id),")
a = a.replace("    functions: requirement.functions || [],", "    functions: requirement.functions || [],")
fs.writeFileSync('api.mjs', a)

// dossier submitter/roles now duplicate requirementView; keep explicit for clarity
console.log('patched')
