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
          content: {}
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
export function step({state,input,calls,results}) {
  const consume = results.map(result => result.id);
  if (state === null) {
    const sources = [], runtime = [];
    for (const record of input.evidence) {
      if (record.id === 'goal' || record.id.startsWith('conversation:')) {
        sources.push(record); runtime.push(record);
      } else if (record.id.startsWith('artifact:')) {
        sources.push(record);
        const {code, instructions, resources, ...content} = record.content;
        runtime.push({...record, content: {...content, ...(resources === undefined ? {} : {
          resources: resources.map(({text,blob,...metadata}) => metadata),
        })}});
      } else if (record.id.startsWith('test:')) runtime.push(record);
      else if (record.id === 'work') {
        runtime.push(record);
        sources.push({...record,content:{...record.content,calls:record.content.calls.filter(call =>
          ['start_service','serve','stop_service','connect_service','inspect_services'].includes(call.name))}});
      } else return {state:null,consume,calls:[],result:{status:'failed',content:'Unrecognized review evidence: '+record.id}};
    }
    return {state:true,consume,calls:[
      {target:'developer_check_sources',args:{evidence:sources}},
      {target:'developer_check_runtime',args:{evidence:runtime}},
    ]};
  }
  if (calls.length !== 2) return {state,consume,calls:[],result:{status:'failed',content:'Review requires both independent assessments'}};
  if (calls.some(call => call.outcome === null)) return {state,consume,calls:[]};
  const answers = {};
  for (const call of calls) {
    if (call.outcome.status !== 'completed') return {state,consume,calls:[],result:call.outcome};
    for (const [name,answer] of Object.entries(call.outcome.content)) {
      if (Object.hasOwn(answers,name)) return {state,consume,calls:[],result:{status:'failed',content:'Duplicate review criterion: '+name}};
      answers[name] = answer;
    }
  }
  return {state,consume,calls:[],result:{status:'completed',content:answers}};
}
