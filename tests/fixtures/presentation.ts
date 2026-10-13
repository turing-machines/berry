import {instanceTools} from '../../composition/instance.ts'
import { compose } from '../../composition/compose.ts'
import type {UIRenderer} from '../../composition/ui-renderers.ts'
import { UIHost } from '../../composition/ui-host.ts'
import { MemoryStore } from '../../adapters/stores/memory.ts'
import { SystemClock } from '../../adapters/clock/system.ts'
import { JavaScript } from '../../adapters/code/javascript.ts'
import { compositionLoader } from '../../composition/native.ts'
import { buildComposition } from '../../native/build.ts'
import { ModelCatalog } from '../../machine/models/catalog.ts'
import { stateTools } from '../../machine/state.ts'
import type { Binding } from '../../machine/control/step.ts'
import type { Json } from '../../machine/memory/value.ts'
import type { Store } from '../../machine/history/store.ts'
import type { SurfaceReference } from '../../machine/ui/content.ts'

export const html = `<!doctype html><html><head><title>Shared form</title></head><body>
<h1>Shared form</h1><label>Note <input id="note"></label><button id="save">Save</button><button id="retry">Retry pending</button><button id="load">Load saved</button><output id="result"></output>
<script src="api/client.js"></script>
<script>
const output = document.querySelector('#result');
let busy = false;
async function deliver(action, input) {
  if (busy) return;
  busy = true;
  try {
    let pending = (await berryUI.pending())[0];
    if (!pending) {
      if (!action) { output.textContent = 'No pending action'; return; }
      pending = {action, input, requestId: crypto.randomUUID()};
      await berryUI.submit(action, input, pending.requestId);
    } else if (action) { output.textContent = 'Retry pending action first'; return; }
    else await berryUI.retry(pending.requestId);
    for (;;) {
      const observed = await berryUI.inspect(pending.requestId);
      if (observed.refused || observed.outcome) {
        output.textContent = observed.refused || JSON.stringify(observed.outcome.content);
        await berryUI.acknowledge(pending.requestId);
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

export async function presentationFixture(store: Store = new MemoryStore(), renderers?: readonly UIRenderer[]) {
  const clock = new SystemClock(), code = new JavaScript()
  let ui!: UIHost
  const publisher: Binding = {id: 'publisher', version: '1', definition: {name: 'publisher', description: 'Publish a presentation', input: {type: 'array', items: {}}, output: {type: 'array', items: {}}},
    port: {input: true, output: true, limits: {messages: 32, bytes: 1048576, pending: 8}},
    step: ({state, input, results}) => {
      const operations = input as {target: string; args: Json}[]
      if (state === null) {
        if(Array.isArray(input) && input.length && input.every(item=>item && typeof item==='object' && 'surface' in item))
          return {state:input,consume:[],calls:[],updates:[{kind:'message',content:{type:'response.completed',response:{id:'presentation:'+JSON.stringify(input),content:{presentation:input}}}}],result:{status:'completed',content:input}}
        return {state: [], consume: [], calls: operations.map(operation=>({...operation,output:operation.target==="machine.ui.publish"})),again:true}
      }
      const collected = [...state as Json[], ...results.map(item => item.outcome.content)]
      return {state: collected, consume: results.map(item => item.id), calls: [], ...(collected.length === operations.length ? {
        updates: [{kind: 'message' as const, content: {type: 'response.completed', response: {id: `presentation:${JSON.stringify(collected)}`, content: {presentation: [{text: 'Before the form'}, {text: 'After the form'}]}}}}],
        result: {status: 'completed' as const, content: collected}} : {})}
    }}
  const machine = await compose(store, machine => {
    ui = new UIHost(machine, clock, renderers)
    return [publisher, ...ui.bindings,...instanceTools(machine,ui.instanceScope), ...stateTools(machine.state!, 'user')]
  }, 2, {load: compositionLoader(new ModelCatalog([]), ["machine.state.read", "machine.state.write", "machine.ui.publish", "machine.ui.unpublish", "machine.instance.read"], code)})
  const sources = [{path: 'save.md', content: `---
name: save
description: Save a note in durable machine state.
language: javascript
input: {type: string}
output: {type: object}
tools: [machine.state.read, machine.state.write]
---
export default async function(input, tools) { const result=await tools["machine.state.read"]({key:'ui-notes'}); return tools["machine.state.write"]({key:'ui-notes',version:result.version,value:[...(result.value || []),input]}) }`}, {path: 'read_notes.md', content: `---
name: read_notes
description: Read retained notes.
language: javascript
input: {type: 'null'}
output: {type: object}
tools: [machine.state.read]
---
export default async function(input, tools) { return tools['machine.state.read']({key:'ui-notes'}) }`}]
  const root = await machine.prepare(buildComposition(sources, 'save', ['read_notes'], ["machine.state.read", "machine.state.write"], [],
    [{uri: 'file:///index.html', mimeType: 'text/html', blob: Buffer.from(html).toString('base64')}]), ["machine.state.read", "machine.state.write"])
  const configuration = {title: 'Shared form', fallback: 'Save a note in the machine.', format:'html', document:html,
    actions: ['save', 'load'].map(name => ({name, root, entry: name === 'load' ? 'read_notes' : name, uses: 32, limits: {calls: 8, steps: 24, concurrency: 1, timeout: 30000}}))}
  const publish = async (count = 1, permissions = ["machine.ui.publish", "machine.ui.unpublish", "machine.state.read", "machine.state.write"]) => {
    const executionId = await machine.start('publisher', Array.from({length: count}, () => ({target: "machine.ui.publish", args: configuration})), permissions,
      {calls: 16, steps: 48, concurrency: 1, deadline: clock.now() + 30000})
    const outcome = await machine.run(executionId)
    if (outcome.status !== 'completed') throw new Error(JSON.stringify(outcome))
    return {executionId, sources: outcome.content as readonly SurfaceReference[]}
  }
  return {machine, ui, root, clock, code, store, sources, configuration, publish, entry: {target: 'publisher', permissions: ["machine.ui.publish", "machine.ui.unpublish", "machine.state.read", "machine.state.write"], conversation: true as const},
    close: async () => {await ui.close(); await machine.close(); await code.close()}}
}
