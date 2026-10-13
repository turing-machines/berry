import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, readFile, readdir, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {HostBridge} from '../adapters/discovery/bridge.ts'
import {ProcessOwners} from '../components/computer/owner.ts'

test('host discovery serves observations without acquiring execution dependencies', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-host-observation-'))
  const bridge = new HostBridge({command: process.execPath,
    args: [fileURLToPath(new URL('./fixtures/host-observation.mjs', import.meta.url))],
    environment: Object.fromEntries(Object.entries(process.env).filter(([name, value]) => value !== undefined
      && ['PATH', 'SYSTEMROOT', 'TEMP', 'TMP', 'USERPROFILE', 'HOME', 'USERNAME'].includes(name.toUpperCase()))) as Record<string, string>})
  t.after(async () => {await bridge.close(); await rm(directory, {recursive: true, force: true})})
  const info = await bridge.request<{platform: string}>({action: 'info'}, t.signal)
  assert.equal(info.platform, process.platform)
  const scan = await bridge.request<{candidates: unknown[]}>({action: 'scan', workspace: directory, profiles: []}, t.signal)
  assert.deepEqual(scan.candidates, [])
  await assert.rejects(bridge.request({action: 'configure', component: 'explicit', workspace: directory,
    directory: join(directory, 'owners')}, t.signal), /Execution graph was requested/)
})

test('an idle host helper joins shutdown without paying the operation deadline', {timeout: 10000}, async t => {
  const environment = Object.fromEntries(Object.entries(process.env).filter(([name, value]) => value !== undefined
    && ['PATH', 'SYSTEMROOT', 'TEMP', 'TMP', 'USERPROFILE', 'HOME', 'USERNAME', 'APPDATA', 'LOCALAPPDATA'].includes(name.toUpperCase()))) as Record<string, string>
  const bridge = new HostBridge({command: process.execPath,
    args: [fileURLToPath(new URL('../components/computer/host-worker.ts', import.meta.url))], environment})
  t.after(() => bridge.close())
  await bridge.request({action: 'info'}, AbortSignal.timeout(5000))
  const started = performance.now()
  await bridge.close()
  assert.ok(performance.now() - started < 750, 'Idle release must finish before the one-second forced-exit deadline')
})

test('host callbacks retain workspace CAS and ordered process output through the native bridge and owner journal',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'berry-host-callbacks-')),workspace=join(directory,'workspace'),owners=join(directory,'owners')
  await mkdir(workspace)
  const environment=Object.fromEntries(Object.entries(process.env).filter(([name,value])=>value!==undefined
    && ['PATH','SYSTEMROOT','TEMP','TMP','USERPROFILE','HOME','USERNAME','APPDATA','LOCALAPPDATA'].includes(name.toUpperCase()))) as Record<string,string>
  const bridges:HostBridge[]=[]
  const open=()=>{const bridge=new HostBridge({command:process.execPath,args:[fileURLToPath(new URL('../components/computer/host-worker.ts',import.meta.url))],environment});bridges.push(bridge);return bridge}
  t.after(async()=>{await Promise.allSettled(bridges.map(bridge=>bridge.close()));await rm(directory,{recursive:true,force:true})})
  const signal=()=>AbortSignal.timeout(10000),configure={action:'configure',component:'foreign-computer',directory:owners,workspace}
  const bridge=open(),path=join(workspace,'note.txt')
  await bridge.request(configure,signal())
  const saved=await bridge.request<{version:string}>({action:'write-text',path,content:'First\r\nSecond 🍓\r\nThird\r\n'},signal())
  assert.deepEqual(await bridge.request({action:'read-text',path,line:2,limit:1},signal()),{content:'Second 🍓\r\n',version:saved.version})
  assert.deepEqual(await bridge.request({action:'write-text',path,content:'Unsafe replacement'},signal()),{refused:true})
  assert.deepEqual(await bridge.request({action:'write-text',path:join(directory,'outside.txt'),content:'Escaped'},signal()),{refused:true})
  await bridge.request({action:'write-text',path,content:'Accepted',version:saved.version},signal())
  assert.deepEqual(await bridge.request({action:'write-text',path,content:'Stale',version:saved.version},signal()),{refused:true})
  assert.equal(await readFile(path,'utf8'),'Accepted')
  await bridge.request({action:'own',call:'ordered',launch:{command:process.execPath,
    args:['-e',"process.stdout.write('one');setTimeout(()=>process.stderr.write('two'),50);setTimeout(()=>process.stdout.write('🍓'),100)"],
    cwd:workspace,timeout:10000,bytes:65536,orderedOutput:true},environment:[]},signal())
  let output='',cursor=0
  for(let i=0;i<50;i++){
    const {observation}=await bridge.request<{observation:{cursor:number;output:string;state:string;more:boolean}}>({action:'observe',call:'ordered',after:cursor,milliseconds:100},signal())
    output+=observation.output;cursor=observation.cursor
    if(observation.state==='exited' && !observation.more)break
  }
  assert.equal(output,'onetwo🍓')
  await bridge.request({action:'stop',call:'ordered'},signal())
  await bridge.close()
  const restored=open();await restored.request(configure,signal());await restored.request({action:'attach',call:'ordered'},signal())
  const last=await restored.request<{observation:{output:string}}>({action:'read',call:'ordered',after:cursor},signal())
  assert.equal(last.observation.output,'','A retained terminal cursor must not repeat the last output page')
  await ProcessOwners.erase(owners)
})

test('host transport loss preserves one original process and attach confirms stop without replay', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-host-')), workspace = join(directory, 'workspace'), owners = join(directory, 'owners'), marker = join(workspace, 'starts')
  await mkdir(workspace)
  const environment = Object.fromEntries(Object.entries(process.env).filter(([name, value]) => value !== undefined
    && ['PATH', 'SYSTEMROOT', 'TEMP', 'TMP', 'USERPROFILE', 'HOME', 'USERNAME', 'APPDATA', 'LOCALAPPDATA'].includes(name.toUpperCase()))) as Record<string, string>
  const bridges: HostBridge[] = []
  const open = () => {const bridge = new HostBridge({command: process.execPath, args: [fileURLToPath(new URL('../components/computer/host-worker.ts', import.meta.url))], environment}); bridges.push(bridge); return bridge}
  t.after(async () => {await Promise.allSettled(bridges.map(bridge => bridge.close())); await rm(directory, {recursive: true, force: true})})
  const signal = () => AbortSignal.timeout(10000), configure = {action: 'configure', component: 'foreign-computer', directory: owners, workspace}
  const first = open()
  const configuration = await first.request(configure, signal())
  const script = 'require("node:fs").appendFileSync(process.argv[1],"one\\n"); process.stdout.write("ready\\n"); setInterval(()=>{},1000)'
  await first.request({action: 'own', call: 'original', launch: {command: process.execPath, args: ['-e', script, marker], cwd: workspace, timeout: 15000, bytes: 65536}, environment: []}, signal())
  for (let i = 0; i < 30; i++) {
    const result = await first.request<{observation: {stdout: string}}>({action: 'observe', call: 'original', after: 0, milliseconds: 100}, signal())
    if (result.observation.stdout.includes('ready')) break
  }
  assert.equal(await readFile(marker, 'utf8'), 'one\n')
  await first.close()
  const [entry] = await readdir(owners)
  assert.equal(JSON.parse(await readFile(join(owners, entry!, 'journal.json'), 'utf8')).finished, false,
    'Losing a transport alone must preserve the original live process; explicit Reset now stops it')
  const restored = open()
  assert.deepEqual(await restored.request(configure, signal()), configuration)
  await restored.request({action: 'attach', call: 'original'}, signal())
  await restored.request({action: 'stop', call: 'original'}, signal())
  assert.equal(await readFile(marker, 'utf8'), 'one\n', 'Neither attach nor loss can start another process')
  await ProcessOwners.erase(owners)
})

test('completed host turns release connection capacity while original duplicate calls refuse', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-host-capacity-')), workspace = join(directory, 'workspace'), owners = join(directory, 'owners')
  await mkdir(workspace)
  const environment = Object.fromEntries(Object.entries(process.env).filter(([name, value]) => value !== undefined
    && ['PATH', 'SYSTEMROOT', 'TEMP', 'TMP', 'USERPROFILE', 'HOME', 'USERNAME', 'APPDATA', 'LOCALAPPDATA'].includes(name.toUpperCase()))) as Record<string, string>
  const bridge = new HostBridge({command: process.execPath, args: [fileURLToPath(new URL('../components/computer/host-worker.ts', import.meta.url))], environment})
  t.after(async () => {await bridge.close(); await rm(directory, {recursive: true, force: true})})
  const signal = () => AbortSignal.timeout(10000)
  await bridge.request({action: 'configure', component: 'foreign-computer', directory: owners, workspace}, signal())
  for (let i = 0; i < 10; i++) {
    const request = {action: 'own', call: 'turn-' + i, launch: {command: process.execPath, args: ['-e', 'setInterval(()=>{},1000)'], cwd: workspace, timeout: 10000, bytes: 65536}, environment: []}
    await bridge.request(request, signal())
    await assert.rejects(bridge.request(request, signal()), /no launch was repeated/)
    await bridge.request({action: 'stop', call: request.call}, signal())
  }
  await ProcessOwners.erase(owners)
})
