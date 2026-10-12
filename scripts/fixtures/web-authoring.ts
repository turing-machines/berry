import {readFileSync} from 'node:fs'
import {parseSource} from '../../native/parse.ts'

const reference = {instructions: ['native_authoring', 'application_authoring', 'model_composition'].map(name => {
  const source = parseSource(readFileSync('bundles/authoring/guides/' + name + '.md', 'utf8'))
  if (!('instructions' in source)) throw new Error('Agent Builder guide must contain instructions')
  return source.instructions
}).join('\n\n')}
// Quote the complete current reference. Prose boundaries are not a stable API.
// Native source references stay inside a fence; environment references use the
// template engine's literal escape instead of reading the evaluator's host.
const fence = '`'.repeat(Math.max(3, ...[...reference.instructions.matchAll(/`+/g)].map(match => match[0].length)) + 1)
const nativeReference = fence + 'markdown\n' + reference.instructions.replaceAll('{{env.', '\\{{env.') + '\n' + fence
const guide = `Use the following current developer reference for native syntax and capabilities. The evaluator performs build, preparation, execution and verification after you return source artifacts.\n${nativeReference}\n
For this authoring evaluation, return source artifacts rather than a development report. The required JSON is {files:[{path,mimeType,text}],sources:[{path,content}],entry:string,requirements:string[]}.
Files are ordinary UTF-8; the evaluation runner writes these artifacts and a manifest, then calls real machine.package.build, machine.package.prepare and serve Tools. This returned artifact schema is specific to the evaluator, not the machine.package.build argument schema. Only Markdown routine definitions belong in sources. Never duplicate HTML, CSS or ordinary JS files in sources. Use sources:[],requirements:[],entry:"" for a static site or ordinary Node server. No Markdown wrapping.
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
