import {Site, readFile, uiContext} from './berry-sdk.mjs'
import {createHash} from 'node:crypto'

const digest = value => 'sha256:' + createHash('sha256').update(JSON.stringify(value)).digest('hex')
const text = value => typeof value === 'string' ? value : ''
const escape = value => text(value).replace(/[&<>"']/g, character => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[character]))

function selection(project) {
  if (!project || !Array.isArray(project.edits) || !Array.isArray(project.shots)) throw new Error('A review requires a saved project')
  const media = []
  const add = (file, title, seconds, type, format = 'video') => {
    if (!/^sha256:[a-f0-9]{64}$/.test(file?.$ref) || seconds !== null && (!Number.isFinite(seconds) || seconds <= 0)) throw new Error('Invalid retained review operand')
    const path = `/media/${media.length}.${format === 'video' ? 'mp4' : format === 'audio' ? 'audio' : 'image'}`
    const item = {path, file, title: text(title).slice(0, 160), seconds, type, format}
    media.push(item)
    return item
  }
  project.edits.forEach((edit, index) => add(edit.file, `Edit ${index + 1}`, edit.seconds, 'edit'))
  project.shots.forEach((shot, index) => add(shot.file, `Scene ${index + 1} · ${text(shot.caption)}`, shot.seconds, 'shot'))
  if (project.music) add(project.music, 'Soundtrack', null, 'source', 'audio')
  if (project.character) add(project.character, 'Visual reference', null, 'source', 'image')
  for (const [index, file] of Object.entries(project.frames ?? {})) add(file, `Scene ${Number(index) + 1} · source image`, null, 'source', 'image')
  if (project.revisionFrame) add(project.revisionFrame, 'Revision source image', null, 'source', 'image')
  if (!media.length) throw new Error('The project has no retained media yet')
  return {title: text(project.plan?.title).slice(0, 160), media, complete: project.edits.length > 0,
    unknownCharges: (project.generations ?? []).filter(item => (item.result ?? item.outcome?.content)?.billingUnknown).length,
    pending: !!project.pending,
    review: text(project.reviews?.at(-1)?.observations).slice(0, 4000), verdict: text(project.reviews?.at(-1)?.verdict)}
}

export function reviewHTML(project) {
  const data = JSON.stringify(project).replaceAll('<', '\\u003c')
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(project.title)} · Video Studio</title>
<style>
:root{color-scheme:light dark;font:15px/1.5333 system-ui,sans-serif;color:var(--berry-foreground,CanvasText);background:var(--berry-background,Canvas)}
*{box-sizing:border-box;scrollbar-width:thin;scrollbar-color:var(--berry-scrollbar-thumb,auto) var(--berry-scrollbar-track,transparent)}
body{margin:0}main{max-width:1100px;margin:auto;padding:20px}header{display:flex;align-items:center;justify-content:space-between;gap:20px;margin-bottom:20px}h1{font-size:22px;font-weight:600;line-height:1.3;margin:6px 0;overflow-wrap:anywhere}p{margin:6px 0;color:var(--berry-muted-foreground,GrayText)}.label{font-size:13px;color:var(--berry-muted-foreground,GrayText)}
video,img{display:block;width:100%;max-height:65vh;object-fit:contain;background:var(--berry-muted,Canvas);border:1px solid var(--berry-border,ButtonBorder);border-radius:18px}audio{width:100%}[hidden]{display:none!important}
select,button{font:inherit;color:inherit;background:var(--berry-card,Canvas);border:1px solid var(--berry-border,ButtonBorder);border-radius:12px;padding:8px 12px;min-height:40px}button{cursor:pointer;text-align:left}button:hover,select:hover{background:var(--berry-muted,ButtonFace)}button[aria-pressed=true]{border-color:var(--berry-primary,Highlight);color:var(--berry-primary,Highlight);background:var(--berry-muted,ButtonFace)}:is(button,select,a,summary):focus-visible{outline:2px solid var(--berry-primary,Highlight);outline-offset:3px}select:disabled{opacity:.5}
nav{display:flex;gap:12px;overflow-x:auto;padding:6px 0 12px}nav button{min-width:160px;max-width:230px;flex-shrink:0;font-size:13px}nav span{display:block;color:var(--berry-muted-foreground,GrayText);font-size:12px;margin-top:6px}h2{font-size:15px;font-weight:600;margin:20px 0 6px}#selected{margin-top:12px}#status:empty{display:none}details{margin-top:20px;border-top:1px solid var(--berry-border,ButtonBorder);padding-top:12px}summary{cursor:pointer}#observations{white-space:pre-wrap}a{color:var(--berry-primary,LinkText);text-underline-offset:3px}footer{margin-top:20px;font-size:13px;color:var(--berry-muted-foreground,GrayText)}@media(max-width:600px){main{padding:12px}header{align-items:flex-start;flex-direction:column;gap:12px}h1{font-size:20px}video{max-height:50vh}}
</style></head>
<body><main><header><div><div class="label">Video Studio · Review</div><h1>${escape(project.title)}</h1></div><label>Version <select id="versions" aria-label="Film version"></select></label></header>
<p id="status"></p><video id="player" controls playsinline preload="metadata"></video><audio id="audio" controls preload="metadata" hidden></audio><img id="image" alt="Selected retained project image" hidden><div id="selected" aria-live="polite"></div>
<h2>Scenes and source media</h2><nav id="shots" aria-label="Source scenes"></nav>
<details><summary>Visual review</summary><p id="verdict"></p><p id="observations"></p></details>
<footer><a id="download" download>Download selected media</a><p>Discuss changes in your Berry conversation. This view only plays saved media.</p></footer></main>
<script>${uiContext}</script>
<script>const data=${data},player=document.getElementById('player'),versions=document.getElementById('versions'),shots=document.getElementById('shots');
const edits=data.media.filter(item=>item.type==='edit'),audio=document.getElementById('audio'),image=document.getElementById('image');
function choose(item){
  player.pause();audio.pause();player.removeAttribute('src');audio.removeAttribute('src');image.removeAttribute('src');
  player.hidden=item.format!=='video';audio.hidden=item.format!=='audio';image.hidden=item.format!=='image';
  const selected=item.format==='image'?image:item.format==='audio'?audio:player;selected.src='.'+item.path;
  versions.value=item.type==='edit'?item.path:'';
  document.getElementById('selected').textContent=item.title+(item.seconds?' · '+item.seconds+' s':'');
  document.getElementById('download').href='.'+item.path;
  document.querySelectorAll('nav button').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.path===item.path)));
}
const placeholder=document.createElement('option');placeholder.value='';placeholder.textContent='Choose film version';placeholder.disabled=true;versions.append(placeholder);
for(const item of edits){const option=document.createElement('option');option.value=item.path;option.textContent=item.title+' · '+item.seconds+' s';versions.append(option);}
for(const item of data.media.filter(item=>item.type!=='edit')){const button=document.createElement('button');button.type='button';button.textContent=item.title;button.dataset.path=item.path;button.setAttribute('aria-pressed','false');const duration=document.createElement('span');duration.textContent=item.seconds?item.seconds+' s':item.format;button.append(duration);button.onclick=()=>choose(item);shots.append(button);}
versions.onchange=()=>choose(edits.find(item=>item.path===versions.value));versions.disabled=!edits.length;choose(edits.at(-1)??data.media[0]);document.getElementById('status').textContent=(data.complete?'':'Partial project · no completed film yet. ')+(data.unknownCharges?'Some retained media have unconfirmed charges. ':'')+(data.pending?'An original generation needs inspection.':'');document.getElementById('verdict').textContent=data.verdict==='revise'?'Further correction requested':'Recorded review';document.getElementById('observations').textContent=data.review||'No visual review recorded.';
</script></body></html>`
}

export function reviewDriver(id, release, content) {
  const definition = {name: id + '.open', description: 'Open read-only playback of the explicitly supplied project, source scenes and retained edits. Uses existing Services and scoped retained files; no generation or editing operation is exposed by the page.',
    input: {type: 'object', properties: {name: {type: 'string'}, scope: {type: 'string', enum: ['instance']}, project: {type: 'object'}},
      required: ['name', 'project'], additionalProperties: false}, output: {type: 'object'}}
  return {name: 'video_review_' + digest(id).slice(7, 23), version: digest({release, definition}), definition,
    recoverable: true, restoreDefault: true,
    async prepare(input, call) {
      if (!call.memory) throw new Error('Review requires the admitted call operands')
      const selected = selection(input.project)
      for (const item of selected.media) {
        call.signal.throwIfAborted()
        const type = readFile(await call.memory.get(item.file.$ref)).mediaType
        const allowed = item.format === 'video' ? ['video/mp4'] : item.format === 'audio' ? ['audio/mpeg', 'audio/mp3', 'audio/wav'] : ['image/png', 'image/jpeg']
        if (!allowed.includes(type)) throw new Error('Review media does not match its declared role')
      }
      return {name: input.name, ...(input.scope ? {scope: input.scope} : {}), selected}
    },
    async validate(configuration) {
      const selected = configuration?.selected
      if (!selected || typeof selected.title !== 'string' || !Array.isArray(selected.media) || !selected.media.length
        || selected.media.some((item, index) => !['video', 'audio', 'image'].includes(item.format) || item.path !== `/media/${index}.${item.format === 'video' ? 'mp4' : item.format === 'audio' ? 'audio' : 'image'}` || !/^sha256:[a-f0-9]{64}$/.test(item.file?.$ref)))
        throw new Error('Invalid retained review selection')
    },
    async start(_id, configuration, signal) {
      signal.throwIfAborted()
      const access = content()
      const site = new Site({index: '/index.html', policy: 'embedded', files: [
        {path: '/index.html', mimeType: 'text/html; charset=utf-8', bytes: Buffer.from(reviewHTML(configuration.selected))},
        ...configuration.selected.media.map(item => ({path: item.path, file: {root: item.file.$ref, get: root => access.value(root)}})),
      ], call: async () => {throw new Error('This review has no actions')}, inspect: async () => {throw new Error('This review has no executions')}})
      try {
        const url = await site.listen()
        if (signal.aborted) {await site.close(); signal.throwIfAborted()}
        return {read: () => ({url, presentation: 'web/1', ready: true, title: configuration.selected.title}), close: () => site.close()}
      } catch (error) {await site.close(); throw error}
    },
  }
}
