const chartData = {
  meeting: {
    height: 1260,
    description: 'Audio preparation splits into parallel speech recognition and speaker analysis. Both results join before alignment. Notes and tasks are extracted in parallel, joined and reviewed. Repairs return to the affected stage.',
    groups: [
      {x:150,y:270,w:800,h:145,label:'IN PARALLEL · independent audio jobs'},
      {x:150,y:698,w:800,h:145,label:'IN PARALLEL · two focused language prompts'}
    ],
    bars: [{id:'fork-a',x:330,y:246,w:440},{id:'join-a',x:330,y:460,w:440,label:'WAIT FOR BOTH',sub:'Transcript + speaker timing'},{id:'fork-b',x:330,y:665,w:440},{id:'join-b',x:330,y:886,w:440,label:'JOIN THE RESULTS',sub:'Notes + tasks + source references'}],
    nodes: [
      {id:'input',x:550,y:58,w:320,h:64,title:['Meeting recording'],resource:'One request',shape:'terminal'},
      {id:'prepare',x:550,y:164,w:300,h:82,title:['Prepare audio'],resource:'Audio tools',stage:0},
      {id:'asr',x:330,y:348,w:280,h:100,title:['Recognize the words'],resource:'ASR speech model',stage:1},
      {id:'speakers',x:770,y:348,w:280,h:100,title:['Who spoke when?'],resource:'Speaker diarization model',stage:2},
      {id:'align',x:550,y:584,w:330,h:86,title:['Align words + speakers'],resource:'Timestamp alignment tools',stage:3},
      {id:'notes',x:330,y:778,w:280,h:100,title:['Summaries + decisions'],resource:'Language model · prompt A',stage:4,override:{name:'Summarize and identify decisions',description:'This prompt extracts the meeting summary and actual decisions. A separate prompt extracts tasks at the same time from the same source-linked transcript.'}},
      {id:'tasks',x:770,y:778,w:280,h:100,title:['Tasks + owners + dates'],resource:'Language model · prompt B',stage:4},
      {id:'review',x:550,y:1030,w:232,h:132,title:['Ready to','deliver?'],resource:'Review model',shape:'decision',stage:5},
      {id:'deliver',x:550,y:1185,w:360,h:76,title:['Save reviewed notes + tasks'],resource:'Keep citations and unresolved points',shape:'terminal',stage:6}
    ],
    edges: [
      {d:'M550 90 V123',tags:[]},
      {d:'M550 205 V246',tags:['parallel']},
      {d:'M330 250 V298',kind:'async',tags:['parallel','async']},
      {d:'M770 250 V298',kind:'async',tags:['parallel','async']},
      {d:'M330 398 V457',kind:'async',tags:['parallel','async']},
      {d:'M770 398 V457',kind:'async',tags:['parallel','async']},
      {d:'M550 463 V541',tags:['parallel','async']},
      {d:'M550 627 V665',tags:['parallel']},
      {d:'M330 669 V728',tags:['parallel']},
      {d:'M770 669 V728',tags:['parallel']},
      {d:'M330 828 V883',tags:['parallel']},
      {d:'M770 828 V883',tags:['parallel']},
      {d:'M550 890 V964',tags:[]},
      {d:'M550 1096 V1147',tags:[],label:'Accepted',lx:618,ly:1124},
      {d:'M434 1030 H88 V348 H190',kind:'repair',tags:['repair'],label:'Revisit disputed audio',lx:250,ly:1008},
      {d:'M666 1030 H1012 V778 H910',kind:'repair',tags:['repair'],label:'Revise notes',lx:859,ly:1008}
    ],
    modes: {
      overview:{text:'Read from top to bottom. The audio jobs run in parallel, their results join, and two language prompts work in parallel before a shared review.'},
      parallel:{text:'Two forks, two joins: recognize words alongside speakers; then extract notes alongside tasks. Each join waits for the results its next step needs.',active:['prepare','asr','speakers','align','notes','tasks'],bars:['fork-a','join-a','fork-b','join-b']},
      async:{text:'Illustrative snapshot: the transcript is ready while speaker analysis is still running. The caller can report progress or handle input; alignment waits for both results. Starting a job is not completing it.',active:['prepare','asr','speakers','align'],states:{asr:'Ready',speakers:'Still running',align:'Waiting for both'},bars:['fork-a','join-a']},
      repair:{text:'A disputed word returns to the audio stage. An unsupported task returns to extraction. Recheck the affected output; preserve unrelated accepted work.',active:['asr','tasks','review'],bars:[]}
    }
  },
  video: {
    height: 1660,
    description: 'Music preparation and visual development run in parallel. Their results join into a timed shot plan. Different video models generate shots asynchronously. Ready shots enter the edit while others run. The final clip waits for all required shots and review; defects return to generation or editing.',
    groups: [
      {x:150,y:156,w:800,h:308,label:'IN PARALLEL · music and visual development'},
      {x:65,y:759,w:970,h:152,label:'ASYNC JOBS · different models, independent completion'}
    ],
    bars: [{id:'fork-a',x:315,y:122,w:470},{id:'join-a',x:315,y:530,w:470,label:'WAIT FOR BOTH',sub:'Music timing + visual references'},{id:'fork-b',x:210,y:730,w:680}],
    nodes: [
      {id:'input',x:550,y:58,w:350,h:66,title:['Creative brief + optional track'],resource:'One request',shape:'terminal'},
      {id:'music',x:315,y:234,w:280,h:92,title:['Choose or create music'],resource:'Track input / music model',stage:0},
      {id:'concept',x:785,y:234,w:280,h:92,title:['Develop the visual concept'],resource:'Language model · director',stage:2,override:{name:'Develop the visual concept',description:'Develop the story premise, character and visual direction from the brief while music preparation runs. Exact shot timing stays provisional until the selected track is analyzed.',input:'The user’s creative brief, character requirements and visual references.',output:'A visual concept and shared character/style guide, without committing final shot timings.',check:'The idea matches the brief. Do not pretend the music timing is known yet.',next:'Create visual references. The later timed-plan stage joins these with the actual music map.'}},
      {id:'audio',x:315,y:391,w:280,h:92,title:['Map beats + energy'],resource:'Audio model + analysis tools',stage:1},
      {id:'references',x:785,y:391,w:280,h:92,title:['Create visual references'],resource:'Image generation model',stage:3,override:{input:'The provisional visual concept, character and style guide.',output:'Selected character references and visual keyframes for the timed plan.'}},
      {id:'plan',x:550,y:648,w:350,h:88,title:['Lock the timed shot plan'],resource:'Language model · storyboard',stage:2},
      {id:'shot-a',x:210,y:839,w:240,h:104,title:['Generate shot A'],resource:'Video model A',stage:4},
      {id:'shot-b',x:550,y:839,w:240,h:104,title:['Generate shot B'],resource:'Video model B',stage:4},
      {id:'shot-c',x:890,y:839,w:240,h:104,title:['Generate shot C'],resource:'Video model A or C',stage:4},
      {id:'collect',x:550,y:1015,w:310,h:90,title:['Collect completed shots'],resource:'Results can arrive in any order',kind:'tool',stage:4,override:{name:'Collect completed shots',resource:'Recorded completion handling',type:'tool',description:'Accept each completed shot with its job and shot identity. A pending job remains pending; the editor can use already available shots without treating the whole batch as finished.',input:'Completion results from independently running video jobs.',output:'Available shot assets plus the identities of pending or failed jobs.',check:'A start receipt is not a completed shot. Match every completion to its own job and shot.',sampleLabel:'Illustrative asynchronous state',sample:'Shot A ready · shot B still rendering · shot C ready',next:'Update the draft as results arrive. Finish only after required jobs are resolved.'}},
      {id:'edit',x:550,y:1150,w:310,h:84,title:['Assemble available shots'],resource:'Timeline + audio tools',stage:5,override:{description:'Build a rough cut from ready shots while others render. Keep explicit placeholders for missing shots and update the timeline as their results arrive.',input:'Ready shots, pending-shot identities, the music and timed plan.',output:'A rough timeline that clearly identifies any missing shots.',check:'A partial edit is a draft. Do not pass it to final review as a complete clip.'}},
      {id:'ready',x:550,y:1280,w:220,h:110,title:['All required','shots ready?'],resource:'Completion check',shape:'decision',kind:'tool',stage:5,override:{name:'Wait for every required shot',resource:'Completion check',type:'tool',description:'Gate final review on the actual completion of required shots. Continue accepting results while jobs remain pending.',input:'The shot plan, completed job results and the current draft.',output:'Continue collecting, proceed to review, or report an unresolved failure.',check:'Pending and failed jobs are not successful assets. Do not silently omit a required shot.',next:'Wait for later completion without repeating the job. Investigate a failed job before a new attempt.'}},
      {id:'review',x:550,y:1448,w:232,h:124,title:['Clip','approved?'],resource:'Review models',shape:'decision',stage:6},
      {id:'export',x:550,y:1594,w:350,h:78,title:['Export the accepted clip'],resource:'Finished video + project assets',shape:'terminal',stage:7}
    ],
    edges: [
      {d:'M550 91 V122',tags:['parallel']},
      {d:'M315 126 V188',kind:'async',tags:['parallel','async']},
      {d:'M785 126 V188',kind:'async',tags:['parallel','async']},
      {d:'M315 280 V345',tags:['parallel']},
      {d:'M785 280 V345',tags:['parallel']},
      {d:'M315 437 V527',tags:['parallel']},
      {d:'M785 437 V527',tags:['parallel']},
      {d:'M550 534 V604',tags:['parallel']},
      {d:'M550 692 V730',tags:['parallel','async']},
      {d:'M210 734 V787',kind:'async',tags:['parallel','async']},
      {d:'M550 734 V787',kind:'async',tags:['parallel','async']},
      {d:'M890 734 V787',kind:'async',tags:['parallel','async']},
      {d:'M210 891 V1015 H395',kind:'async',tags:['async']},
      {d:'M550 891 V970',kind:'async',tags:['async']},
      {d:'M890 891 V1015 H705',kind:'async',tags:['async']},
      {d:'M550 1060 V1108',tags:['async']},
      {d:'M550 1192 V1225',tags:['async']},
      {d:'M660 1280 H1010 V1015 H705',kind:'async',tags:['async'],label:'No · keep collecting',lx:838,ly:1259},
      {d:'M550 1335 V1386',tags:[],label:'Yes',lx:592,ly:1366},
      {d:'M550 1510 V1555',tags:[],label:'Accepted',lx:617,ly:1539},
      {d:'M434 1448 H85 V839 H90',kind:'repair',tags:['repair'],label:'Fix affected shot',lx:254,ly:1425},
      {d:'M434 1448 H141 V1150 H395',kind:'repair',tags:['repair'],label:'Fix timing',lx:274,ly:1128}
    ],
    modes: {
      overview:{text:'Music and visual development begin in parallel. After their join, video models create separate shots. The editor can start with ready shots; final review waits for the complete clip.'},
      parallel:{text:'Independent branches overlap: prepare music while developing the visual concept, then generate shots A, B and C with their selected video models.',active:['music','concept','audio','references','plan','shot-a','shot-b','shot-c'],bars:['fork-a','join-a','fork-b']},
      async:{text:'Illustrative snapshot: A and C are ready; B is still rendering. Ready shots enter the rough cut. The agent continues work, but the completion gate prevents a partial draft from becoming the final clip.',active:['shot-a','shot-b','shot-c','collect','edit','ready'],states:{'shot-a':'Ready','shot-b':'Still rendering','shot-c':'Ready',collect:'Receiving results',edit:'Draft in progress',ready:'Waiting'},bars:['fork-b']},
      repair:{text:'Review routes a visual defect to the affected shot, or a timing defect to the edit. Keep accepted assets and recheck the changed sequence. The example return arrow highlights shot A.',active:['shot-a','edit','review'],bars:[]}
    }
  }
};

const chartElement = id => document.getElementById(id);
const svgEscape = value => String(value).replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[char]));
let currentExample = 'meeting';
let currentMode = 'overview';

function svgDefinitions(prefix) {
  return `<defs>${['normal','async','repair'].map(type => `<marker id="${prefix}-${type}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 Z" class="arrow-${type}"/></marker>`).join('')}</defs>`;
}

function svgNode(node, index, prefix) {
  const {x,y,w,h} = node;
  const stage = node.stage === undefined ? null : agentExamples[currentExample].stages[node.stage];
  const kind = node.kind || (stage?.type === 'tool' ? 'tool' : 'model');
  const shape = node.shape === 'decision'
    ? `<polygon points="${x},${y-h/2} ${x+w/2},${y} ${x},${y+h/2} ${x-w/2},${y}"/>`
    : `<rect x="${x-w/2}" y="${y-h/2}" width="${w}" height="${h}" rx="${node.shape === 'terminal' ? h/2 : 12}"/>`;
  const startY = y - (node.title.length > 1 ? 17 : 9);
  return `<g class="chart-node ${kind} ${node.shape || ''}" data-node="${node.id}"${stage ? ` tabindex="0" role="button" aria-controls="stage-dialog" aria-haspopup="dialog" aria-label="${svgEscape(node.title.join(' ') + ': ' + node.resource)}" data-node-index="${index}"` : ''}><title>${svgEscape(node.title.join(' ') + ' — ' + node.resource)}</title>${shape}${node.title.map((line,i)=>`<text class="chart-node-title" x="${x}" y="${startY+i*22}" text-anchor="middle">${svgEscape(line)}</text>`).join('')}<text class="chart-node-resource" x="${x}" y="${startY+(node.title.length-1)*22+24}" text-anchor="middle">${svgEscape(node.resource)}</text><text class="chart-state" x="${x}" y="${node.shape === 'decision' ? y-h/2-9 : y+h/2-9}" text-anchor="middle"></text></g>`;
}

function renderFlowchart() {
  const graph = chartData[currentExample];
  const prefix = `chart-${currentExample}`;
  let html = `<svg class="flowchart" viewBox="0 0 1100 ${graph.height}" xmlns="http://www.w3.org/2000/svg" aria-labelledby="chart-title chart-description"><title id="chart-title">${currentExample==='meeting'?'Meeting intelligence':'Music-video director'} flowchart</title><desc id="chart-description">${svgEscape(graph.description)}</desc>${svgDefinitions(prefix)}`;
  html += graph.groups.map(group=>`<g class="chart-group"><rect x="${group.x}" y="${group.y}" width="${group.w}" height="${group.h}" rx="18"/></g>`).join('');
  html += graph.edges.map((edge,index)=>`<path class="chart-edge ${edge.kind || 'normal'}" data-edge="${index}" d="${edge.d}" marker-end="url(#${prefix}-${edge.kind || 'normal'})"/>`).join('');
  html += graph.groups.map(group=>`<g class="chart-group"><text x="${group.x+group.w/2}" y="${group.y+20}" text-anchor="middle">${svgEscape(group.label)}</text></g>`).join('');
  html += graph.bars.map(bar=>`<g class="chart-bar" data-bar="${bar.id}"><rect x="${bar.x}" y="${bar.y-3}" width="${bar.w}" height="6" rx="3"/>${bar.label?`<text class="bar-label" x="550" y="${bar.y+26}" text-anchor="middle">${bar.label}</text><text class="bar-subtitle" x="550" y="${bar.y+47}" text-anchor="middle">${bar.sub}</text>`:''}</g>`).join('');
  html += graph.edges.filter(edge=>edge.label).map(edge=>`<g class="edge-label ${edge.kind || 'normal'}"><rect x="${edge.lx-edge.label.length*3.75-8}" y="${edge.ly-15}" width="${edge.label.length*7.5+16}" height="22" rx="4"/><text x="${edge.lx}" y="${edge.ly}" text-anchor="middle">${svgEscape(edge.label)}</text></g>`).join('');
  html += graph.nodes.map((node,index)=>svgNode(node,index,prefix)).join('');
  html += '</svg>';
  chartElement('chart-canvas').innerHTML = html;
  setMode(currentMode);
}

function setMode(mode) {
  currentMode = mode;
  const graph=chartData[currentExample];
  const view=graph.modes[mode];
  chartElement('chart-explanation').textContent=view.text;
  document.querySelectorAll('.chart-modes button').forEach(button=>{const active=button.dataset.mode===mode;button.classList.toggle('selected',active);button.setAttribute('aria-pressed',String(active));});
  chartElement('chart-canvas').dataset.mode=mode;
  document.querySelectorAll('.chart-node').forEach(node=>{
    const state=view.states?.[node.dataset.node] || '';
    node.classList.toggle('muted',mode!=='overview' && !view.active.includes(node.dataset.node));
    node.dataset.state=state.startsWith('Ready')?'ready':state?'pending':'';
    node.querySelector('.chart-state').textContent=state;
  });
  document.querySelectorAll('.chart-edge').forEach(edge=>edge.classList.toggle('muted',mode!=='overview' && !graph.edges[Number(edge.dataset.edge)].tags.includes(mode)));
  document.querySelectorAll('.chart-bar').forEach(bar=>bar.classList.toggle('muted',mode!=='overview' && !view.bars.includes(bar.dataset.bar)));
}

function showNode(index) {
  const node=chartData[currentExample].nodes[index];
  if(node.stage===undefined) return;
  const stage={...agentExamples[currentExample].stages[node.stage],...node.override};
  const values={'detail-number':'INSIDE THIS BLOCK','detail-resource':stage.resource,'detail-title':stage.name,'detail-description':stage.description,'detail-input':stage.input,'detail-output':stage.output,'detail-check':stage.check,'specimen-label':stage.sampleLabel,'specimen-content':stage.sample,'detail-next':stage.next};
  for(const [id,text] of Object.entries(values))chartElement(id).textContent=text;
  chartElement('detail-resource').dataset.type=stage.type;
  chartElement('stage-dialog').showModal();
}

function changeExample(key) {
  currentExample=key;
  const example=agentExamples[key];
  chartElement('example-workspace').dataset.example=key;
  document.querySelectorAll('.example-choice').forEach(button=>{const active=button.dataset.example===key;button.classList.toggle('selected',active);button.setAttribute('aria-pressed',String(active));});
  for(const [id,text] of Object.entries({'example-request':example.request,'example-result':example.result,'example-team':example.team,'example-conclusion':example.conclusion}))chartElement(id).textContent=text;
  renderFlowchart();
  requestAnimationFrame(()=>{const box=chartElement('chart-scroll');box.scrollLeft=(box.scrollWidth-box.clientWidth)/2;});
}

document.querySelectorAll('.example-choice').forEach(button=>button.addEventListener('click',()=>changeExample(button.dataset.example)));
document.querySelectorAll('.chart-modes button').forEach(button=>button.addEventListener('click',()=>setMode(button.dataset.mode)));
chartElement('chart-size').addEventListener('change',event=>{chartElement('chart-scroll').dataset.size=event.target.value;});
chartElement('chart-canvas').addEventListener('click',event=>{const node=event.target.closest('[data-node-index]');if(node)showNode(Number(node.dataset.nodeIndex));});
chartElement('chart-canvas').addEventListener('keydown',event=>{const node=event.target.closest('[data-node-index]');if(node && ['Enter',' '].includes(event.key)){event.preventDefault();showNode(Number(node.dataset.nodeIndex));}});
chartElement('close-stage').addEventListener('click',()=>chartElement('stage-dialog').close());
chartElement('stage-dialog').addEventListener('click',event=>{if(event.target===chartElement('stage-dialog')){const rect=event.target.getBoundingClientRect();if(event.clientX<rect.left||event.clientX>rect.right||event.clientY<rect.top||event.clientY>rect.bottom)event.target.close();}});
changeExample('meeting');

function renderMachine() {
  const app = (x,title,lines) => `<g class="machine-block"><rect x="${x-103}" y="350" width="206" height="142" rx="12"/><text x="${x}" y="384">${title}</text>${lines.map((line,i)=>`<text class="machine-small" x="${x}" y="${413+i*22}">${line}</text>`).join('')}</g>`;
  const resource = (x,title,lines) => `<g class="machine-block"><rect x="${x-155}" y="853" width="310" height="170" rx="14"/><text class="machine-kind" x="${x}" y="886">${title}</text>${lines.map((line,i)=>`<text class="machine-small" x="${x}" y="${921+i*25}">${line}</text>`).join('')}</g>`;
  chartElement('machine-canvas').innerHTML=`<svg class="machine-diagram" viewBox="0 0 1100 1065" xmlns="http://www.w3.org/2000/svg" role="img" aria-labelledby="machine-svg-title machine-svg-description">
    <title id="machine-svg-title">Berry: a shared machine for agent applications and configured resources</title>
    <desc id="machine-svg-description">Ready-made bundles from outside and compositions created by Agent Builder inside the machine follow preparation, resource binding and permission approval. Installed agents run as applications. The machine controls calls, scheduling, ports, permissions, limits, history and state, and connects agents to configured models, channels and tools such as email and search. Agents own their work policy.</desc>
    ${svgDefinitions('machine')}
    <rect class="machine-boundary" x="60" y="138" width="980" height="638" rx="22"/>
    <text class="machine-heading" x="87" y="165">BERRY MACHINE</text>
    <g class="machine-block"><rect x="125" y="18" width="390" height="78" rx="14"/><text x="320" y="49">Install a ready-made agent</text><text class="machine-small" x="320" y="75">A bundle built outside this machine</text></g>
    <path class="machine-edge" d="M320 96 V122 H460 V180" marker-end="url(#machine-normal)"/>
    <g class="machine-block"><rect x="220" y="180" width="480" height="82" rx="12"/><text x="460" y="211">Prepare the composition</text><text class="machine-small" x="460" y="239">Bind configured resources · grant allowed capabilities</text></g>
    <path class="machine-edge" d="M460 262 V308"/>
    <path class="machine-edge" d="M200 308 H890"/>
    ${[200,430,660,890].map(x=>`<path class="machine-edge" d="M${x} 308 V350" marker-end="url(#machine-normal)"/>`).join('')}
    <text class="machine-label" x="550" y="292" text-anchor="middle">INSTALL &amp; RUN · AGENTS AS APPLICATIONS</text>
    ${app(200,'Assistant',['Prompts + tools + flow','A complete composition'])}
    ${app(430,'Meeting agent',['Speech → notes → review','A complete composition'])}
    ${app(660,'Video agent',['Music + images + video','A complete composition'])}
    ${app(890,'Agent Builder',['Develop → verify → evaluate','Creates new compositions'])}
    <path class="machine-edge" d="M993 420 H1015 V221 H700" marker-end="url(#machine-normal)"/>
    <text class="machine-label" x="865" y="204" text-anchor="middle">DEVELOP INSIDE THE MACHINE</text>
    ${[200,430,660,890].map(x=>`<path class="machine-edge" d="M${x} 492 V525"/>`).join('')}
    <path class="machine-edge" d="M200 525 H890 M550 525 V564" marker-end="url(#machine-normal)"/>
    <text class="machine-label" x="757" y="549" text-anchor="middle">Declared calls, inputs and outputs</text>
    <g class="machine-block control"><rect x="100" y="566" width="900" height="176" rx="16"/><text x="550" y="599">CONTROL · EXECUTION &amp; RESOURCE MANAGEMENT</text><text class="machine-small" x="550" y="627">Runs the declared flow and controls access to shared capabilities</text>
      <text class="machine-small" x="220" y="669">Permissions</text><text class="machine-small" x="220" y="691">Admission + grants</text>
      <text class="machine-small" x="440" y="669">Execution</text><text class="machine-small" x="440" y="691">Calls + routing + limits</text>
      <text class="machine-small" x="660" y="669">Coordination</text><text class="machine-small" x="660" y="691">Ports + schedules + waits</text>
      <text class="machine-small" x="880" y="669">Retained work</text><text class="machine-small" x="880" y="691">History + State</text>
    </g>
    <path class="machine-edge" d="M550 742 V820 M200 820 H900"/>
    <text class="machine-caption machine-policy" x="550" y="763" text-anchor="middle">Agents decide what to do. Machine mechanisms enforce what may run and record the results.</text>
    ${[200,550,900].map(x=>`<path class="machine-edge" d="M${x} 820 V853" marker-end="url(#machine-normal)"/>`).join('')}
    <text class="machine-label" x="550" y="804" text-anchor="middle">CONFIGURED CONNECTIONS THROUGH ADAPTERS · CALLS AND RESULTS</text>
    ${resource(200,'MANY DIFFERENT MODELS',['Language · speech / ASR','Vision · images · video · music','Local or remote resources'])}
    ${resource(550,'CHANNELS & EVENTS',['Chat UI · audio / media','HTTP · schedules · messages','Requests, progress and results'])}
    ${resource(900,'CONCRETE CAPABILITIES',['Email · web search · browser','Files · services · connected APIs','Access under each agent’s grants'])}
    <text class="machine-caption" x="550" y="1051" text-anchor="middle">Agents can share configured resources without becoming one giant prompt.</text>
  </svg>`;
}

chartElement('machine-size').addEventListener('change',event=>{chartElement('machine-scroll').dataset.size=event.target.value;});
renderMachine();
