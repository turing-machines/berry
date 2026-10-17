import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, readFile, readdir, rm, writeFile} from 'node:fs/promises'
import {tmpdir, userInfo} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {createHash} from 'node:crypto'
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

test('host project workspaces retain their scope, file versions and verified transfer without widening the default root', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-host-projects-')), workspace = join(directory, 'workspace'), project = join(directory, 'project')
  await Promise.all([mkdir(workspace), mkdir(project)])
  const bridge = new HostBridge({command: process.execPath, args: [fileURLToPath(new URL('../components/computer/host-worker.ts', import.meta.url))], environment: {PATH: process.env.PATH!}})
  t.after(async () => {await bridge.close(); await rm(directory, {recursive: true, force: true})})
  const signal = () => AbortSignal.timeout(10000)
  await bridge.request({action: 'configure', component: 'projects', directory: join(directory, 'owners'), workspace, projectRoots: [project]}, signal())
  const source = join(workspace, 'attachment.txt'), text = 'Original attachment 🍓'
  await bridge.request({action: 'write-text', path: source, content: text}, signal())
  const selected = await bridge.request<{root: string; version: string}>({action: 'workspace', path: project}, signal())
  const scope = {workspace: selected.root, workspaceVersion: selected.version}
  assert.deepEqual(await bridge.request({action: 'write-text', path: join(project, 'escape.txt'), content: 'No'}, signal()), {refused: true})
  await assert.rejects(bridge.request({action: 'workspace', path: directory}, signal()))
  const expected = {bytes: Buffer.byteLength(text), sha256: 'sha256:' + createHash('sha256').update(text).digest('hex')}
  await bridge.request({...scope, action: 'import-file', source, path: '.berry-attachments/original.txt', expected}, signal())
  const read = await bridge.request<{content: string; version: string}>({...scope, action: 'read-text', path: '.berry-attachments/original.txt', line: 1}, signal())
  assert.equal(read.content, text)
  assert.deepEqual(await bridge.request({...scope, action: 'write-text', path: '.berry-attachments/original.txt', content: 'Overwrite'}, signal()), {refused: true})
  await assert.rejects(bridge.request({...scope, workspaceVersion: 'changed', action: 'read-text', path: '.', line: 1}, signal()))
  await assert.rejects(bridge.request({...scope, action: 'import-file', source, path: 'wrong.txt', expected: {...expected, sha256: 'sha256:' + '0'.repeat(64)}}, signal()))
})

// Codex in WSL could not find npm: nvm adds itself in the interactive startup
// file, which the helper's clean environment never ran.
test('host processes see the search path the account assembles in its login shell, as its own terminal does',
  {skip: !userInfo().shell?.endsWith('bash') && 'The account shell is not bash'}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-host-path-')), workspace = join(directory, 'workspace'), home = join(directory, 'home')
  await Promise.all([mkdir(workspace), mkdir(home)])
  await writeFile(join(home, '.profile'), 'if [ -n "$BASH_VERSION" ] && [ -f "$HOME/.bashrc" ]; then . "$HOME/.bashrc"; fi\n')
  await writeFile(join(home, '.bashrc'), 'case $- in *i*) ;; *) return;; esac\necho "Welcome"\nexport PATH="$HOME/tools:$PATH"\n')
  const bridge = new HostBridge({command: process.execPath, args: [fileURLToPath(new URL('../components/computer/host-worker.ts', import.meta.url))],
    environment: {PATH: '/usr/bin:/bin', HOME: home}})
  t.after(async () => {await bridge.close(); await rm(directory, {recursive: true, force: true})})
  const signal = () => AbortSignal.timeout(10000)
  await bridge.request({action: 'configure', component: 'account-path', directory: join(directory, 'owners'), workspace}, signal())
  await bridge.request({action: 'own', call: 'path', launch: {command: process.execPath, args: ['-e', 'process.stdout.write(process.env.PATH)'],
    cwd: workspace, timeout: 10000, bytes: 65536, orderedOutput: true, inheritEnvironment: ['PATH']}, environment: []}, signal())
  let output = ''
  for (let cursor = 0, i = 0; i < 50; i++) {
    const {observation} = await bridge.request<{observation: {cursor: number; output: string; state: string; more: boolean}}>({action: 'observe', call: 'path', after: cursor, milliseconds: 100}, signal())
    output += observation.output; cursor = observation.cursor
    if (observation.state === 'exited' && !observation.more) break
  }
  assert.ok(output.split(':').includes(join(home, 'tools')), output)
  assert.ok(!output.includes('Welcome'), 'Startup output is not the path')
  await bridge.request({action: 'stop', call: 'path'}, signal())
  await ProcessOwners.erase(join(directory, 'owners'))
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
  // A cold Windows runner can spend more than ten seconds loading the worker's
  // process graph; configuration has the helper's own operation allowance.
  await bridge.request(configure,AbortSignal.timeout(35000),35000)
  const saved=await bridge.request<{version:string}>({action:'write-text',path,content:'First\r\nSecond 🍓\r\nThird\r\n'},signal())
  assert.deepEqual(await bridge.request({action:'read-text',path,line:2,limit:1},signal()),{content:'Second 🍓\r\n',version:saved.version})
  assert.deepEqual(await bridge.request({action:'write-text',path,content:'Unsafe replacement'},signal()),{refused:true})
  assert.deepEqual(await bridge.request({action:'write-text',path:join(directory,'outside.txt'),content:'Escaped'},signal()),{refused:true})
  await bridge.request({action:'write-text',path,content:'Accepted',version:saved.version},signal())
  assert.deepEqual(await bridge.request({action:'write-text',path,content:'Stale',version:saved.version},signal()),{refused:true})
  assert.equal(await readFile(path,'utf8'),'Accepted')
  // Launching a process has the product's process-owner allowance (RemoteSandbox
  // own/start/attach): a cold runner can take seconds to create the first child.
  await bridge.request({action:'own',call:'ordered',launch:{command:process.execPath,
    args:['-e',"process.stdout.write('one');setTimeout(()=>process.stderr.write('two'),50);setTimeout(()=>process.stdout.write('🍓'),100)"],
    cwd:workspace,timeout:10000,bytes:65536,orderedOutput:true},environment:[]},AbortSignal.timeout(35000),35000)
  // Its owner starts it and its own timeout ends it. The wait follows that
  // lifetime, not a count of polls: on a cold runner the owner and node can
  // take seconds to start before the first byte.
  let output='',cursor=0,state='starting',more=true
  for(const until=Date.now()+30000;Date.now()<until && (!['exited','unknown'].includes(state) || more);){
    const {observation}=await bridge.request<{observation:{cursor:number;output:string;state:string;more:boolean}}>({action:'observe',call:'ordered',after:cursor,milliseconds:1000},signal())
    output+=observation.output;cursor=observation.cursor;state=observation.state;more=observation.more
  }
  assert.equal(output,'onetwo🍓',`The ordered output of a process observed as ${state}`)
  await bridge.request({action:'stop',call:'ordered'},signal())
  await bridge.close()
  const restored=open();await restored.request(configure,AbortSignal.timeout(35000),35000);await restored.request({action:'attach',call:'ordered'},AbortSignal.timeout(35000),35000)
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
