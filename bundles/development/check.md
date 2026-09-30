---
name: developer_check
description: Join independent source and observed-runtime classification without discarding either obligation.
language: javascript
input:
  type: object
  properties:
    evidence:
      type: array
      items:
        type: object
        properties:
          id:
            type: string
          content:
            {}
        required:
          - id
          - content
        additionalProperties: false
  required:
    - evidence
  additionalProperties: false
output:
  type: object
tools:
  - developer_check_sources
  - developer_check_runtime
---
export default async function (input, tools) {
  const sources = [], runtime = [];
  for (const record of input.evidence) {
    if (record.id === 'goal' || record.id.startsWith('conversation:')) {
      sources.push(record); runtime.push(record);
    } else if (record.id.startsWith('artifact:')) {
      sources.push(record);
      const {code, modules, instructions, resources, ...content} = record.content;
      runtime.push({...record, content: {...content, ...(resources === undefined ? {} : {
        resources: resources.map(({text,blob,...metadata}) => metadata),
      })}});
    } else if (record.id.startsWith('test:')) runtime.push(record);
    else if (record.id === 'work') {
      runtime.push(record);
      sources.push({...record,content:{...record.content,calls:record.content.calls.filter(call =>
        ['start_service','serve','stop_service','connect_service','inspect_services'].includes(call.name))}});
    } else throw new Error('Unrecognized review evidence: '+record.id);
  }
  const assessments = await Promise.all([
    tools.developer_check_sources({evidence:sources}),
    tools.developer_check_runtime({evidence:runtime}),
  ]);
  const answers = {};
  for (const assessment of assessments) {
    for (const [name,answer] of Object.entries(assessment)) {
      if (Object.hasOwn(answers,name)) throw new Error('Duplicate review criterion: '+name);
      answers[name] = answer;
    }
  }
  return answers;
}
