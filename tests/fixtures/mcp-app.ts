import {readFileSync} from 'node:fs'
import {presentationFixture} from './presentation.ts'
import {htmlRenderer,mcpAppRenderer} from '../../composition/ui-renderers.ts'
import {buildComposition} from '../../routines/build.ts'
import type {SurfaceReference} from '../../machine/ui/content.ts'

export const appHTML=`<!doctype html><html><meta charset="utf-8"><title>MCP notes</title>
<label>Note <input id="note"></label><button id="save" disabled>Save note</button>
<button id="deny" disabled>Try ungranted tool</button><output id="result"></output>
<script type="module">
import {App} from './sdk.js';
const app=new App({name:'Berry interoperability witness',version:'1.0.0'},{});
window.app=app;
app.ontoolinput=value=>{window.initialInput=value};
app.ontoolresult=value=>{window.initialResult=value};
app.onteardown=async()=>({});
const output=document.querySelector('#result');
await app.connect();
window.capabilities=app.getHostCapabilities();
document.querySelector('#save').disabled=false;document.querySelector('#deny').disabled=false;
document.querySelector('#save').onclick=async()=>{try{
 const result=await app.callServerTool({name:'save',arguments:{note:document.querySelector('#note').value}});
 output.textContent=JSON.stringify(result);window.lastResult=result;
}catch(error){output.textContent=error.message}};
document.querySelector('#deny').onclick=async()=>{try{
 output.textContent=JSON.stringify(await app.callServerTool({name:'set_state',arguments:{key:'escape',value:true,version:0}}));
}catch(error){output.textContent=error.message}};
</script></html>`
export async function mcpAppFixture(){
  const f=await presentationFixture(undefined,[htmlRenderer,mcpAppRenderer])
  const sources=f.sources.map(source=>({...source,content:source.content.replace('input: {type: string}','input: {type: object, properties: {note: {type: string}}, required: [note], additionalProperties: false}').replace('[]),input]', '[]),input.note]')}))
  const resources=[{uri:'file:///app.json',mimeType:'application/json',blob:Buffer.from(JSON.stringify({resourceUri:'ui://notes/index.html',toolInput:{arguments:{note:'initial data'}},toolResult:{content:[{type:'text',text:'Initial tool data'}],structuredContent:{note:'initial data'}}})).toString('base64')},{uri:'ui://notes/index.html',mimeType:'text/html;profile=mcp-app',blob:Buffer.from(appHTML).toString('base64')},
    {uri:'ui://notes/sdk.js',mimeType:'application/javascript',blob:readFileSync(new URL('../../clients/app/node_modules/@modelcontextprotocol/ext-apps/dist/src/app-with-deps.js',import.meta.url)).toString('base64')}]
  const config={...f.configuration,title:'MCP notes',format:'mcp-app',index:'file:///app.json',actions:[f.configuration.actions[0]!]}
  const root=await f.machine.install(buildComposition(sources,'save',['read_notes'],['get_state','set_state'],[],resources,
    [{name:'notes',title:config.title,fallback:config.fallback,format:'mcp-app',index:config.index,entry:'save',actions:config.actions}]),['get_state','set_state'])
  config.root=root
  const publish=async()=>{
    const executionId=await f.machine.start('publisher',[{target:'publish_ui',args:config}],f.entry.permissions,{calls:16,steps:48,concurrency:1,deadline:f.clock.now()+30000})
    const result=await f.machine.run(executionId)
    if(result.status!=='completed')throw Error(JSON.stringify(result))
    const source=(result.content as readonly SurfaceReference[])[0]!
    await f.ui.surfaces.resolve(source)
    return {executionId,source}
  }
  return {...f,root,resources,publish}
}
