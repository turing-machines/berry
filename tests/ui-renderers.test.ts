import {test} from 'node:test'
import assert from 'node:assert/strict'
import {presentationFixture} from './fixtures/presentation.ts'
import {Presentation} from '../composition/presentation.ts'
import {htmlRenderer, type UIRenderer} from '../composition/ui-renderers.ts'
import {buildComposition} from '../routines/build.ts'

// A second host-installed producer exercises the extension contract without
// pretending a toy catalog is A2UI or implementing another execution path.
class TextPanel implements UIRenderer {
  readonly format = 'text-panel'
  readonly version = 'text-panel-v1'
  prepare(resources: Parameters<UIRenderer['prepare']>[0], index: string) {
    const resource = resources.find(item=>item.uri===index)
    if (!resource || resource.mimeType!=='text/plain') throw new Error('Text panel requires plain text')
    const text = Buffer.from(resource.blob,'base64').toString('utf8').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
    return {index:'/index.html', files:[{path:'/index.html',mimeType:'text/html',bytes:Buffer.from(`<main><pre>${text}</pre></main>`)}]}
  }
}

test('a second format is composed outside the machine, pins its renderer and retains inert unsupported offers', async t => {
  const f = await presentationFixture();t.after(f.close)
  const resource = {uri:'file:///panel.txt',mimeType:'text/plain',blob:Buffer.from('A retained <panel>').toString('base64')}
  const offer = {name:'panel',title:'Text panel',fallback:'Text panel is unavailable',format:'text-panel',index:resource.uri,actions:[]}
  const root = await f.machine.install(buildComposition([],null,[],[],[],[resource],[offer]),[])
  await f.machine.selectInstallation('panel',0,root)
  assert.equal((await f.ui.offers())[0]!.available,false)
  await assert.rejects(f.ui.launch(root,'panel','default'),/renderer.*unavailable/)
  const ui = new Presentation(f.machine,f.clock,[htmlRenderer,new TextPanel()]);t.after(()=>ui.close())
  const source = await ui.launch(root,'panel','custom'), publication = await ui.surfaces.resolve(source)
  assert.equal((publication.document.content as any).renderer,'text-panel-v1')
  const url = await ui.mount(source,'page')
  assert.match(await (await fetch(url)).text(), /A retained &lt;panel&gt;/)
  assert.equal(f.machine.executions.length,0)
  const changed = new Presentation(f.machine,f.clock,[{format:'text-panel',version:'text-panel-v2',prepare:()=>{throw new Error('Must not render old content')}}]);t.after(()=>changed.close())
  await assert.rejects(changed.mount(source,'old'),/unavailable or changed/)
  assert.deepEqual(await changed.surfaces.resolve(source),publication)
  const invalid = {...resource,mimeType:'application/json'}
  const bad = await f.machine.install(buildComposition([],null,[],[],[],[invalid],[offer]),[])
  await assert.rejects(ui.launch(bad,'panel','invalid'),/plain text/)
  assert.equal((await ui.surfaces.list()).length,1,'Renderer admission failure never publishes a usable surface')
  assert.throws(()=>new Presentation(f.machine,f.clock,[htmlRenderer,htmlRenderer]),/duplicate/)
})
