import { compose } from '../../composition/compose.ts'
import { Presentation } from '../../composition/presentation.ts'
import { MemoryStore } from '../../adapters/stores/memory.ts'
import { SystemClock } from '../../adapters/clock/system.ts'
import { JavaScript } from '../../adapters/code/javascript.ts'
import { compositionLoader } from '../../routines/load.ts'
import { buildComposition } from '../../routines/build.ts'
import { ModelCatalog } from '../../machine/models/catalog.ts'
import { stateTools } from '../../machine/state.ts'
import type { Binding } from '../../machine/control/step.ts'
import type { Json } from '../../machine/memory/value.ts'
import type { Store } from '../../machine/history/store.ts'
import type { SurfaceReference } from '../../machine/ui/content.ts'

export const html = `<!doctype html><html><head><title>Shared form</title></head><body>
<h1>Shared form</h1><label>Note <input id="note"></label><button id="save">Save</button><button id="retry">Retry pending</button><button id="load">Load saved</button><output id="result"></output>
<script>
const output = document.querySelector('#result');
let busy = false;
async function deliver(action, input) {
  if (busy) return;
  busy = true;
  try {
    let pending = JSON.parse(sessionStorage.getItem('pending') || 'null');
    if (!pending) {
      if (!action) { output.textContent = 'No pending action'; return; }
      pending = {action, input, requestId: crypto.randomUUID()};
      sessionStorage.setItem('pending', JSON.stringify(pending));
    } else if (action) { output.textContent = 'Retry pending action first'; return; }
    const response = await fetch('api/calls/' + pending.action, {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({requestId:pending.requestId,input:pending.input})});
    if (!response.ok) throw Error('Delivery unconfirmed; retry the pending action');
    const receipt = await response.json();
    if (receipt.refused) { sessionStorage.removeItem('pending'); throw Error(receipt.refused); }
    // Keep the exact request until its result is observed, including page reload.
    for (;;) {
      const response = await fetch('api/executions/' + encodeURIComponent(receipt.interactionId));
      if (!response.ok) throw Error('Result unconfirmed; retry the pending action');
      const observed = await response.json();
      if (observed.outcome) {
        sessionStorage.removeItem('pending');
        output.textContent = JSON.stringify(observed.outcome.content);
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  } catch(error) { output.textContent = error.message; }
  finally { busy = false; }
}
document.querySelector('#save').onclick = () => deliver('save', document.querySelector('#note').value);
document.querySelector('#load').onclick = () => deliver('load', null);
document.querySelector('#retry').onclick = () => deliver();
</script></body></html>`

export async function presentationFixture(store: Store = new MemoryStore()) {
  const clock = new SystemClock(), code = new JavaScript()
  let ui!: Presentation
  const publisher: Binding = {id: 'publisher', version: '1', definition: {name: 'publisher', description: 'Publish a presentation', input: {type: 'array', items: {}}, output: {type: 'array', items: {}}},
    port: {input: true, output: true, limits: {messages: 32, bytes: 1048576, pending: 8}},
    step: ({state, input, results}) => {
      const operations = input as {target: string; args: Json}[]
      if (state === null) return {state: [], consume: [], calls: operations}
      const collected = [...state as Json[], ...results.map(item => item.outcome.content)]
      return {state: collected, consume: results.map(item => item.id), calls: [], ...(collected.length === operations.length ? {
        updates: [{kind: 'message' as const, content: {type: 'response.completed', response: {id: `presentation:${JSON.stringify(collected)}`, content: {presentation: [{text: 'Before the form'}, ...collected, {text: 'After the form'}]}}}}],
        result: {status: 'completed' as const, content: collected}} : {})}
    }}
  const machine = await compose(store, machine => {
    ui = new Presentation(machine, clock)
    return [publisher, ...ui.bindings, ...stateTools(machine.state!, 'user')]
  }, 2, {load: compositionLoader(new ModelCatalog([]), ['get_state', 'set_state', 'publish_ui', 'retire_ui'], code)})
  const sources = [{path: 'save.md', content: `---
name: save
description: Save a note in durable machine state.
language: javascript
input: {type: string}
output: {type: object}
tools: [get_state, set_state]
---
export function step({state, input, results}) {
  if (state === null) return {state:'read',consume:[],calls:[{target:'get_state',args:{key:'ui-notes'}}]};
  const result = results[0].outcome;
  if (result.status !== 'completed') return {state,consume:results.map(r=>r.id),calls:[],result};
  if (state === 'read') return {state:'write',consume:results.map(r=>r.id),calls:[{target:'set_state',args:{key:'ui-notes',version:result.content.version,value:[...(result.content.value || []),input]}}]};
  return {state,consume:results.map(r=>r.id),calls:[],result};
}`}, {path: 'read_notes.md', content: `---
name: read_notes
description: Read retained notes.
language: javascript
input: {type: 'null'}
output: {type: object}
tools: [get_state]
---
export function step({state,results}) {
  if (state === null) return {state:true,consume:[],calls:[{target:'get_state',args:{key:'ui-notes'}}]};
  return {state,consume:results.map(r=>r.id),calls:[],result:results[0].outcome};
}`}]
  const root = await machine.install(buildComposition(sources, 'save', ['read_notes'], ['get_state', 'set_state'], [],
    [{uri: 'file:///index.html', mimeType: 'text/html', blob: Buffer.from(html).toString('base64')}]), ['get_state', 'set_state'])
  const configuration = {title: 'Shared form', fallback: 'Save a note in the machine.', root, index: 'file:///index.html',
    actions: ['save', 'load'].map(name => ({name, entry: name === 'load' ? 'read_notes' : name, uses: 32, limits: {calls: 8, steps: 24, concurrency: 1, timeout: 30000}}))}
  const publish = async (count = 1, permissions = ['publish_ui', 'retire_ui', 'get_state', 'set_state']) => {
    const executionId = await machine.start('publisher', Array.from({length: count}, () => ({target: 'publish_ui', args: configuration})), permissions,
      {calls: 16, steps: 48, concurrency: 1, deadline: clock.now() + 30000})
    const outcome = await machine.run(executionId)
    if (outcome.status !== 'completed') throw new Error(JSON.stringify(outcome))
    return {executionId, sources: outcome.content as readonly SurfaceReference[]}
  }
  return {machine, ui, root, clock, code, store, sources, configuration, publish, entry: {target: 'publisher', permissions: ['publish_ui', 'retire_ui', 'get_state', 'set_state'], conversation: true as const},
    close: async () => {await ui.close(); await machine.close(); await code.close()}}
}
