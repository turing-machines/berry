import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {parseSource} from '../../routines/parse.ts'

const reference = parseSource(readFileSync('bundles/development/build.md', 'utf8'))
const instructions = 'instructions' in reference ? reference.instructions : ''
const section = (start: string, end: string) => {
  const from = instructions.indexOf(start), to = instructions.indexOf(end, from)
  assert.ok(from >= 0 && to > from, 'Native authoring reference boundaries changed')
  return instructions.slice(from, to)
}
const nativeReference = section('A source is a Markdown file', 'To reuse an installed library')
  + section('For exact logic, use', 'Translate required control flow')
  + section('Declare required media capabilities', 'Installation accepts an immutable candidate')
const guide = `Native format reference (applies to Berry routines only):\n${nativeReference}\n
For this authoring evaluation, return source artifacts rather than a development report. The required JSON is {files:[{path,mimeType,text}],sources:[{path,content}],entry:string,requirements:string[]}.
Files are ordinary UTF-8; the evaluation runner encodes them as bundle bytes and calls real build_agent, prepare_agent and serve Tools. Only Markdown routine definitions belong in sources. Never duplicate HTML, CSS or ordinary JS files in sources. Use sources:[],requirements:[],entry:"" for a static site or ordinary Node server. No Markdown wrapping.
Native routine source uses YAML frontmatter between --- lines: name, description, input/output JSON schemas and its own declared tools. A code routine has language: javascript; its body exports function step({state,input,results}). A model routine instead declares model and its body contains instructions. Internal routine tools use logical names, e.g. tools: [get_state,set_state,analyze_food]. Paths only label source artifacts. External model connections belong in composition requirements. Never put a language: javascript field on a model routine.
Initial state is null. Return {state:<retainedJSON>,consume:[],calls:[{target:'get_state',args:{key:'calories'}}]}.
Later results[0].outcome contains status and content. get_state returns {version,value}; missing value is null. set_state({key,version,value}) returns {version,value}. Declare output:{type:object}; finish with {state,consume:results.map(r=>r.id),calls:[],result:{status:'completed',content:{total:...}}}. Propagate non-completed outcomes unchanged. Host state tools are not JavaScript globals. Do not issue calls on every step; keep explicit phase in state.
Site native API: relative POST api/calls/<export> with application/json {requestId:crypto.randomUUID(),input:{action:'read'}} gives {executionId}. Poll relative GET api/executions/<encodeURIComponent(executionId)> until outcome is non-null. Read outcome.content only after status completed. Every request action needs its own ID. No owner token, no CORS, no external CDNs. Vanilla browser HTML/JS. Do not hard-code the unguessable serving path.`

export function authorSource(entry: string) {
  return {path: 'author.md', content: `---
name: author
description: Author an application and its native routines from requirements.
model: {select: {operation: generation}, max_output_tokens: 16384}
output:
  type: object
  properties:
    files: {type: array, items: {type: object, properties: {path: {type: string}, mimeType: {type: string}, text: {type: string}}, required: [path,mimeType,text], additionalProperties: false}}
    sources: {type: array, description: 'Only native Berry Markdown routines. Empty for a static site or standalone Node server. Never HTML/CSS/JS assets.', items: {type: object, properties: {path: {type: string}, content: {type: string}}, required: [path,content], additionalProperties: false}}
    entry: {type: string, enum: [${JSON.stringify(entry)}], description: 'Native routine name, never an HTML or Node file.'}
    requirements: {type: array, items: {type: string}, description: 'External resources required by the native routines.'}
  required: [files,sources,entry,requirements]
  additionalProperties: false
---
${guide}`}
}
