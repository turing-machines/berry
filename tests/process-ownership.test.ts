import {test} from 'node:test'
import assert from 'node:assert/strict'
import {fork} from 'node:child_process'
import {once} from 'node:events'
import fs, {mkdtemp, mkdir, readFile, rm, symlink, writeFile} from 'node:fs/promises'
import {syncBuiltinESMExports} from 'node:module'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {LocalComputerResource} from '../adapters/computer/resource.ts'
import {ownerRead, ownerWrite, OwnerUnavailable, OwnerJournal} from '../adapters/computer/owner.ts'
import {DockerSandboxResource} from '../adapters/sandbox/resource.ts'
import {secretVault} from './fixtures/secrets.ts'
import {terminalControl, TerminalInputUncertain} from '../adapters/terminal/control.ts'
import {Content} from '../runtime/memory/content.ts'
import {Processes} from '../adapters/computer/processes.ts'
import {Refusal} from '../adapters/refusal.ts'
import {Workspace} from '../adapters/workspace/workspace.ts'
import {clock, environment, until} from "./fixtures/process-ownership.ts"

const address = (value: unknown) => new Content(value, Number.MAX_SAFE_INTEGER).ref

test('terminal input preserves acknowledged writes across interruptions', async t => {
  for (const phase of ['exit', 'write', 'observe'] as const) await t.test(phase, async t => {
    const directory = await mkdtemp(join(tmpdir(), 'berry-terminal-partial-'))
    await writeFile(join(directory, 'input'), '')
    const computer = new LocalComputerResource('computer', environment, clock)
    const program = `process.stdin.setRawMode(true); process.stdout.write('READY'); let size = 0
process.stdin.on('data', bytes => {require('fs').appendFileSync('input', bytes); size += bytes.length; if (${phase === 'exit'} && size >= 8) process.exit(0)})`
    const process = await computer.start({command: globalThis.process.execPath, args: ['-e', program], cwd: directory, timeout: 10000, bytes: 1048576, terminal: {cols: 80, rows: 24}})
    const control = terminalControl(process, clock), failure = new Refusal('Terminal operation was refused')
    t.after(async () => {await control.close(); await process.stop(); await process.done; await rm(directory, {recursive: true, force: true})})
    await until(() => process.read(), page => page.screen!.lines[0]!.startsWith('READY'))
    // Hold exit observation until the real child has consumed the text; inject
    // refusals at the write/read boundary without racing PTY delivery timers.
    if (phase === 'exit') t.mock.method(process, 'observe', async () => {await process.done; return process.read()})
    if (phase === 'observe') t.mock.method(process, 'observe', async () => {throw failure})
    if (phase === 'write') {
      const write = process.write.bind(process)
      t.mock.method(process, 'write', async (chars: string, end: boolean, signal: AbortSignal) => {
        if (chars === '\r') throw failure
        await write(chars, end, signal)
      })
    }
    const text = phase === 'write' ? '🌍'.repeat(262144) : 'accepted'
    if (phase === 'write') {
      await assert.rejects(control.type({chars: text + '!'}, t.signal), /Nothing was typed/)
      assert.equal(control.input(), undefined)
    }
    const input = {keys: ['Enter'], ...(phase === 'observe' ? {} : {chars: text})}
    await assert.rejects(control.type(input, AbortSignal.timeout(5000)), error => {
      assert.ok(error instanceof TerminalInputUncertain)
      if (phase !== 'exit') assert.equal(error.cause, failure)
      return true
    })
    const expected = phase === 'observe' ? '\r' : text
    await until(() => readFile(join(directory, 'input'), 'utf8'), text => text === expected)
    assert.equal(control.input()?.by, 'agent', 'A later interruption cannot erase the acknowledged input')
    if (phase === 'write') await assert.rejects(control.type({keys: ['Enter']}, AbortSignal.timeout(5000)), error => error === failure,
      'A new call refused before its first write must not inherit a previous call’s sent state')
  })
})

test('SIGKILL of the backend preserves the original process, filtered journal, IO and launch identity', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-process-owner-')), custody = (await secretVault(join(directory, 'custody')))
  await custody.set('WITNESS', 'fixture-retained-secret', ['process'])
  const owners = join(directory, 'owners'), id = 'crash-witness'
  const launch = {command: process.execPath, args: ['-e', `require('fs').appendFileSync('starts','once\\n'); process.stdout.write('READY ' + process.env.KEY + '\\n'); process.stdin.on('data', x => {process.stdout.write(x); if(x.toString().includes('FINISH')) process.exit(0)}); setTimeout(()=>process.exit(2),20000)`], cwd: directory, timeout: 21000, bytes: 1048576}
  const imports = {computer: pathToFileURL(resolve('adapters/computer/resource.ts')).href, clock: pathToFileURL(resolve('adapters/clock/system.ts')).href, vault: pathToFileURL(resolve('tests/fixtures/secrets.ts')).href}
  const backendPath = join(directory, 'backend.mjs')
  await writeFile(backendPath, `import {LocalComputerResource} from ${JSON.stringify(imports.computer)}; import {SystemClock} from ${JSON.stringify(imports.clock)}; import {secretVault} from ${JSON.stringify(imports.vault)};
const c = new LocalComputerResource('computer', ${JSON.stringify(environment)},new SystemClock(),(await secretVault(${JSON.stringify(custody.directory)})),undefined,${JSON.stringify(owners)});
await c.own(${JSON.stringify(id)},${JSON.stringify(launch)},[{name:'KEY',secret:'WITNESS'}],undefined,undefined,null); process.send({ready:true}); setInterval(()=>{},1000)`)
  const backend = fork(backendPath, [], {execArgv: [], stdio: ['ignore', 'ignore', 'inherit', 'ipc']})
  let handle: Awaited<ReturnType<LocalComputerResource['attach']>> | undefined
  t.after(async () => {if (backend.exitCode === null && backend.signalCode === null) backend.kill(); await handle?.stop(); await handle?.done; await rm(directory, {recursive: true, force: true})})
  await once(backend, 'message', {signal: AbortSignal.timeout(10000)})
  backend.kill('SIGKILL'); await once(backend, 'exit')
  const fetchOwner = globalThis.fetch
  let statusRequests = 0
  t.mock.method(globalThis, 'fetch', (...args: Parameters<typeof fetch>) => {
    const [, init] = args
    if (typeof init?.body === 'string' && JSON.parse(init.body).action === 'status') statusRequests++
    return fetchOwner(...args)
  })
  const replacement = new LocalComputerResource('computer', environment, clock, custody, undefined, owners)
  handle = await replacement.attach(id)
  await until(() => handle!.read(), page => /READY \[secret withheld\]/.test(page.stdout))
  const observing = statusRequests
  await clock.wait(800, t.signal)
  assert.equal(statusRequests, observing, 'A quiet process holds its status observation instead of polling')
  const identity = await ownerRead<{port: number; token: string}>(join(owners, address(id).slice(7), 'owner.json'))
  const status = (wait: boolean, signal: AbortSignal) => fetchOwner(`http://127.0.0.1:${identity.port}/`, {
    method: 'POST', headers: {authorization: 'Bearer ' + identity.token, 'content-type': 'application/json'},
    body: JSON.stringify({action: 'status', wait}), signal,
  }).then(async response => {await response.arrayBuffer(); return response.status})
  const cancelled = new AbortController()
  const waiting = Array.from({length: 16}, () => status(true, AbortSignal.any([t.signal, cancelled.signal])))
  const settled = Promise.allSettled(waiting)
  try {
    assert.equal(await Promise.race(waiting), 409, 'Excess observers cannot overrun the owner request bound')
    cancelled.abort()
    await settled
    assert.equal(await until(() => status(false, t.signal), code => code !== 409), 200,
      'Disconnected status observers release capacity without ending the process')
  } finally {cancelled.abort(); await settled}
  await assert.rejects(new LocalComputerResource('replacement-installation', environment, clock, custody, undefined, owners).attach(id), /binding changed/)
  assert.equal(await readFile(join(directory, 'starts'), 'utf8'), 'once\n')
  await handle.write('AFTER_RESTART\n', false, AbortSignal.timeout(5000))
  await until(() => handle!.read(), page => page.stdout.includes('AFTER_RESTART'))
  await handle.write('FINISH\n', false, AbortSignal.timeout(5000)); await handle.done
  // Software installed since, or another launch, changes the search path; the
  // binding and its retained process stay the same.
  assert.equal(new LocalComputerResource('computer', {...environment, PATH: '/installed:' + environment.PATH}, clock, custody, undefined, owners).version, replacement.version)
  const retained = JSON.stringify(await replacement.inspect(id))
  assert.equal(retained.includes('fixture-retained-secret'), false)
  assert.match(retained, /AFTER_RESTART/)
  await clock.wait(2300)
  const ended = await replacement.attach(id)
  assert.equal((await ended.read()).state, 'exited')
  assert.equal((await ended.read()).exitCode, 0)
  await ended.done
  assert.equal(await readFile(join(directory, 'starts'), 'utf8'), 'once\n')
})

test("yielded processes recover their exact deadline and output cursor through ordinary computer.write_stdin", async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-session-recovery-'))
  await mkdir(join(directory, 'workspace'))
  const workspace = new Workspace(join(directory, 'workspace'))
  const computer = () => new LocalComputerResource('computer', environment, clock, undefined, undefined, join(directory, 'owners'))
  const first = new Processes(workspace, clock, computer()), reopened = new Processes(workspace, clock, computer())
  t.after(async () => {await reopened.close(); await first.close(); await workspace.close(); await rm(directory, {recursive: true, force: true})})
  const launched = await first.exec({command: process.execPath, args: ['-e', `process.stdout.write('READY\\n');process.stderr.write('diagnostic\\n');process.stdin.on('data',x=>{process.stdout.write(x);process.exit(0)})`], timeout: 10000, yield_time_ms: 100},
    {id: 'original-session-call', signal: AbortSignal.timeout(15000)})
  assert.equal(launched.isError, false, JSON.stringify(launched))
  const receipt = launched.content as any
  const stopWaiting = new AbortController()
  const pending = reopened.write({process_id: receipt.process_id, after: 0, until: 'exit'},
    {id: 'cancel-observation', signal: stopWaiting.signal})
  stopWaiting.abort()
  await assert.rejects(pending, {name: 'AbortError'})
  const written = await reopened.write({process_id: receipt.process_id, after: 0, chars: 'AFTER_RECOVERY\n', until: 'exit'},
    {id: 'new-input-call', signal: AbortSignal.timeout(10000)})
  assert.equal(written.isError, false, JSON.stringify(written))
  const ended = written.content as any
  assert.equal(ended.deadline, receipt.deadline)
  assert.equal(ended.state, 'exited')
  assert.equal(ended.stdout, 'READY\nAFTER_RECOVERY\n')
  assert.equal(ended.stderr, 'diagnostic\n')
  const tail = (await reopened.write({process_id: receipt.process_id, after: ended.cursor},
    {id: 'read-only', signal: t.signal})).content as any
  assert.equal(tail.stderr, '')
  assert.equal(Object.hasOwn(tail, 'diagnostics'), false)
  assert.equal(ended.exitCode, 0)
})

test('recovered processes share the retention bound even after refused input, preserving live and uncertain owners', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-recovered-retention-')), owners = join(directory, 'owners')
  const workspace = new Workspace(directory)
  const computer = new LocalComputerResource('computer', environment, clock, undefined, undefined, owners)
  const processes = new Processes(workspace, clock, computer)
  let live: Awaited<ReturnType<LocalComputerResource['own']>> | undefined
  t.after(async () => {
    try {
      await live?.stop(); await live?.done
      await processes.close().catch(error => assert.match(String(error), /Process cleanup could not be confirmed/))
      await computer.close(); await workspace.close()
    } finally {await rm(directory, {recursive: true, force: true})}
  })
  const read = (id: string, chars = '') => processes.write({process_id: address(id), chars, yield_time_ms: 0},
    {id: 'read-' + id, signal: AbortSignal.timeout(5000)})
  const retained = Array.from({length: 35}, (_, index) => ({id: index === 0 ? 'uncertain' : 'completed-' + (index - 1),
    finished: index > 0, refused: index > 0 && index % 2 === 0}))
  for (const {id, finished} of retained) {
    const root = join(owners, address(address(id)).slice(7))
    await mkdir(root, {recursive: true, mode: 0o700})
    const identity = {role: 'command' as const, token: address(id).slice(7), version: computer.version, context: {cwd: directory, deadline: Date.now() + 30000}}
    await ownerWrite(join(root, 'owner.json'), identity)
    const journal = await OwnerJournal.create(root, identity)
    try {
      journal.write({token: identity.token, version: identity.version, finished, offset: 0,
        observation: {stdout: '', stderr: '', cursor: 1, more: false, state: finished ? 'exited' : 'running',
          exitCode: finished ? 0 : null, signal: null, timedOut: false, truncated: false}},
        [{after: 0, cursor: 1, stdout: id, stderr: ''}])
    } finally {journal.close()}
  }
  // Fixture writes must not consume the live owner's execution deadline.
  live = await computer.own(address('protected'), {command: process.execPath,
    args: ['-e', 'process.stdin.resume()'], cwd: directory, timeout: 30000, bytes: 1024})
  assert.equal((await read('protected')).isError, false)
  for (const {id, refused} of retained) {
    const result = await read(id, refused ? 'late input' : '')
    assert.equal(result.isError, refused)
    if (refused) assert.match(String(result.content), /no longer writable/)
    else assert.equal((result.content as {stdout: string}).stdout, id)
  }
  assert.equal(processes.observe('protected')?.state, 'running')
  assert.equal(processes.observe('uncertain')?.state, 'unknown')
  assert.equal(processes.live, 2, 'Both a running and an unconfirmed owner keep their slots')
  for (let index = 0; index < 34; index++)
    assert.equal(processes.observe('completed-' + index)?.state, index < 4 ? undefined : 'exited')
  const recovered = await read('completed-0')
  assert.equal(recovered.isError, false)
  assert.equal((recovered.content as {stdout: string}).stdout, 'completed-0', 'Eviction releases only the in-memory handle, not its retained output')
  assert.equal(processes.observe('completed-4'), undefined)
  assert.equal(processes.observe('protected')?.state, 'running')
  assert.equal(processes.observe('uncertain')?.state, 'unknown')
})

test('command scope isolates live handles and durable recovery without a second process registry', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-command-scope-'))
  await mkdir(join(directory, 'workspace'))
  const workspace = new Workspace(join(directory, 'workspace'))
  const computer = () => new LocalComputerResource('computer', environment, clock, undefined, undefined, join(directory, 'owners'))
  const recoveredComputer = computer()
  const first = new Processes(workspace, clock, computer()), reopened = new Processes(workspace, clock, recoveredComputer)
  t.after(async () => {await reopened.close(); await first.close(); await workspace.close(); await rm(directory, {recursive: true, force: true})})
  const call = (id: string) => ({id, signal: AbortSignal.timeout(15000)})
  const launched = await first.exec({command: process.execPath,
    args: ['-e', `process.stdout.write('PRIVATE_TAX_OUTPUT\\n');process.stdin.on('data', x => {process.stdout.write(x);process.exit(0)})`],
    timeout: 15000, yield_time_ms: 100}, call('tax-command'), 'taxes')
  assert.equal(launched.isError, false)
  assert.equal(await first.lookup('tax-command', 'taxes', t.signal), null)
  assert.equal(first.live, 1, 'A lookup releases only its observer while the command is running')
  const receipt = launched.content as {process_id: string; cursor: number; deadline: number}
  assert.equal(first.observe('tax-command', 'family'), undefined)
  assert.equal(first.observe('tax-command'), undefined)
  assert.equal(first.observe('tax-command', 'taxes')?.process_id, receipt.process_id)
  for (const processes of [first, reopened]) for (const scope of ['family', undefined]) {
    for (const input of [{}, {chars: 'FOREIGN_INPUT\\n'}, {terminate: true}]) {
      const refused = await processes.write({process_id: receipt.process_id, yield_time_ms: 0, ...input}, call('foreign'), scope)
      assert.equal(refused.isError, true)
      assert.doesNotMatch(JSON.stringify(refused), /PRIVATE_TAX_OUTPUT/)
    }
    await processes.release('tax-command', scope)
    assert.equal(await processes.resident('tax-command', scope), false)
  }
  const identityPath = join(directory, 'owners', address(address(['taxes', receipt.process_id])).slice(7), 'owner.json')
  const identity = await readFile(identityPath, 'utf8')
  try {
    await writeFile(identityPath, JSON.stringify({...JSON.parse(identity), version: 'unavailable-original-binding'}))
    await assert.rejects(reopened.release('tax-command', 'taxes'), OwnerUnavailable,
      'Unavailable ownership must not be reported as successful release')
    await assert.rejects(reopened.resident('tax-command', 'taxes'), OwnerUnavailable)
  } finally {await writeFile(identityPath, identity)}
  assert.equal(await reopened.resident('tax-command', 'taxes'), true, 'Restart inspects the exact original owner')
  // A borrowed lookup has its own cancellation and cannot release the command’s slot.
  const observer = await recoveredComputer.attach(address(['taxes', receipt.process_id]))
  await observer.release?.()
  const attached = t.mock.method(recoveredComputer, 'attach')
  const written = await reopened.write({process_id: receipt.process_id, after: 0, chars: 'OWN_INPUT\n', yield_time_ms: 1000}, call('tax-peer'), 'taxes')
  assert.equal(written.isError, false)
  assert.equal((written.content as {deadline: number}).deadline, receipt.deadline)
  const ended = await until(async () => (await reopened.write({process_id: receipt.process_id, yield_time_ms: 100}, call('tax-read'), 'taxes')).content as any,
    value => value.state === 'exited')
  assert.equal(ended.stdout, 'PRIVATE_TAX_OUTPUT\nOWN_INPUT\n')
  assert.equal(ended.exitCode, 0)
  const handle = await attached.mock.calls[0]!.result!
  await handle.done
  assert.equal(await reopened.resident('tax-command', 'taxes'), false)
  const status = handle.status
  const uncertain = t.mock.getter(handle, 'status', () => ({...status, state: 'unknown'}))
  const stop = t.mock.method(handle, 'stop', async () => {})
  assert.equal(await reopened.resident('tax-command', 'taxes'), true, 'A finished observer does not prove process exit')
  await reopened.release('tax-command', 'taxes')
  assert.equal(stop.mock.callCount(), 1, 'Unconfirmed termination must reach its owner')
  uncertain.mock.restore()
  stop.mock.restore()
})

test('an unavailable owner retains uncertainty and refuses input or a replacement launch', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-owner-unavailable-')), owners = join(directory, 'owners')
  const computer = () => new LocalComputerResource('computer', environment, clock, undefined, undefined, owners)
  const id = 'unavailable', original = computer()
  const launch = {command: process.execPath, args: ['-e', `process.stdout.write('ORIGINAL\\n');setTimeout(()=>process.exit(0),15000)`], cwd: directory, timeout: 16000, bytes: 65536}
  const processHandle = await original.own(id, launch)
  t.after(async () => {await processHandle.stop(); await processHandle.done; await rm(directory, {recursive: true, force: true})})
  const root = join(owners, address(id).slice(7))
  await until(() => original.inspect(id), value => value?.observation.stdout.includes('ORIGINAL') === true)
  const identity = JSON.parse(await readFile(join(root, 'owner.json'), 'utf8'))
  await writeFile(join(root, 'owner.json'), JSON.stringify({...identity, port: 1}))
  const replacement = computer(), uncertain = await replacement.attach(id)
  assert.equal((await uncertain.read()).state, 'unknown')
  assert.match((await uncertain.read()).stdout, /ORIGINAL/)
  await assert.rejects(uncertain.done, /unavailable/)
  await assert.rejects(uncertain.write('again', false, AbortSignal.timeout(1000)), /no longer writable/)
  await assert.rejects(replacement.own(id, launch), /termination is unconfirmed/)
  assert.equal((await processHandle.read()).state, 'running')
})

test('stopping after a failed observation reaches the original live owner and confirms its release', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-owner-stop-')), owners = join(directory, 'owners')
  const computer = () => new LocalComputerResource('computer', environment, clock, undefined, undefined, owners)
  const original = computer(), id = 'unobserved'
  const processHandle = await original.own(id, {command: process.execPath,
    args: ['-e', 'setInterval(()=>{},1000)'], cwd: directory, timeout: 30000, bytes: 65536})
  t.after(async () => {await processHandle.stop(); await processHandle.done; await rm(directory, {recursive: true, force: true})})
  const identity = JSON.parse(await readFile(join(owners, address(id).slice(7), 'owner.json'), 'utf8'))
  const fetch = globalThis.fetch
  const outage = t.mock.method(globalThis, 'fetch', (url: Parameters<typeof fetch>[0], options?: Parameters<typeof fetch>[1]) => {
    if (String(url) === `http://127.0.0.1:${identity.port}/` && options?.body === JSON.stringify({action: 'status', wait: false}))
      return Promise.reject(new Error('Injected observation transport failure'))
    return fetch(url, options)
  })
  const uncertain = await computer().attach(id)
  await assert.rejects(uncertain.done, /unavailable/)
  outage.mock.restore()
  assert.equal((await uncertain.read()).state, 'unknown')
  await uncertain.stop()
  assert.equal((await uncertain.read()).state, 'exited')
  assert.equal(uncertain.cleanupFailure, undefined)
  await processHandle.done
  assert.equal((await original.inspect(id))!.finished, true)
})

test('unattached command owners retain the eight-process admission bound across backend replacement', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-inherited-commands-')), owners = join(directory, 'owners')
  const journals: OwnerJournal[] = []
  t.after(async () => {for (const journal of journals) journal.close(); await rm(directory, {recursive: true, force: true})})
  const computer = new LocalComputerResource('computer', environment, clock, undefined, undefined, owners)
  for (let index = 0; index < 8; index++) {
    const root = join(owners, address('command:' + index).slice(7))
    await mkdir(root, {recursive: true, mode: 0o700})
    const identity = {role: 'command' as const, token: String(index).padStart(64, '0'), version: computer.version, context: {cwd: directory, deadline: Date.now() + 10000}}
    await writeFile(join(root, 'owner.json'), JSON.stringify(identity))
    const journal = await OwnerJournal.create(root, identity)
    journals.push(journal)
    journal.write({token: identity.token, version: identity.version, finished: false, offset: 0,
      observation: {stdout: '', stderr: '', cursor: 0, more: false, state: 'running', exitCode: null, signal: null, timedOut: false, truncated: false}})
  }
  const launch = {command: process.execPath, args: ['-e', 'process.stdout.write("ADMITTED")'], cwd: directory, timeout: 5000, bytes: 65536}
  await assert.rejects(computer.own('extra', launch), /Process capacity/)
  const ended = journals[0]!, retained = ended.state
  ended.write({...retained, finished: true, observation: {...retained.observation, state: 'exited'}})
  // Two independently constructed suppliers share the last place. Keep the
  // winner alive until both decisions are known, then confirm it can finish.
  const peer = new LocalComputerResource('computer', environment, clock, undefined, undefined, owners)
  const compete = {...launch, timeout: null, args: ['-e', 'process.stdin.resume(); process.stdin.on("end", () => process.stdout.write("ADMITTED"))']}
  const decisions = await Promise.allSettled([computer.own('extra', compete), peer.own('other', compete)])
  const winners = decisions.flatMap(result => result.status === 'fulfilled' ? [result.value] : [])
  t.after(() => Promise.all(winners.map(process => process.stop())).then(() => {}))
  assert.equal(winners.length, 1)
  const admitted = winners[0]!
  await admitted.write('', true, t.signal)
  await admitted.done
  const observed = await admitted.read()
  assert.equal(observed.stdout, 'ADMITTED', JSON.stringify(observed))
})

// A live trial ended a healthy service as "unknown": the owner's
// journal replace was refused with EPERM while another process held the file,
// which Windows does even for a reader, and the stranded `journal.json.next`
// held the update. The replace waits for such a handle within a bound; any
// other failure is not retried.
test('concurrent atomic journal publication retains complete reads without false owner loss', async t => {
  const directory=await mkdtemp(join(tmpdir(),'berry-owner-read-')),path=join(directory,'owner.json')
  t.after(()=>rm(directory,{recursive:true,force:true}))
  const record=(revision:number)=>({revision,check:'owner-revision-'+revision})
  await ownerWrite(path,record(0))
  await Promise.all([
    (async()=>{for(let revision=1;revision<=250;revision++)await ownerWrite(path,record(revision))})(),
    ...Array.from({length:4},async()=>{
      let previous=0
      for(let index=0;index<400;index++){
        const value=await ownerRead<{revision:number;check:string}>(path)
        assert.ok(value.revision>=previous && value.revision<=250)
        assert.deepEqual(value,record(value.revision));previous=value.revision
      }
    }),
  ])
  assert.deepEqual(await ownerRead(path),record(250))
  await writeFile(path,'{"incomplete":')
  await assert.rejects(ownerRead(path),SyntaxError)
  await assert.rejects(ownerRead(directory),/Invalid process owner record/)
  if(process.platform!=='win32'){
    const link=join(directory,'journal-link.json');await symlink(path,link)
    await assert.rejects(ownerRead(link),/Invalid process owner record/)
  }
})

test('a journal replace waits out a held file within its bound and reports other failures at once', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-owner-write-')), path = join(directory, 'owner.json')
  t.after(() => rm(directory, {recursive: true, force: true}))
  const denied = (code: string) => Object.assign(new Error(code), {code})
  const rename = fs.rename
  let attempts = 0, failure = 'EPERM', transient = true
  t.mock.method(fs, 'rename', async (...args: Parameters<typeof fs.rename>) => {
    if (++attempts <= 3 || !transient) throw denied(failure)
    await rename(...args)
  })
  syncBuiltinESMExports()
  try {
    await ownerWrite(path, {revision: 1})
    assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), {revision: 1})
    attempts = 0; transient = false; failure = 'EBUSY'
    await assert.rejects(ownerWrite(path, {revision: 2}), /EBUSY/)
    assert.ok(attempts > 1 && attempts < 20, 'A held file has a finite retry bound')
    attempts = 0; failure = 'ENOSPC'
    await assert.rejects(ownerWrite(path, {revision: 3}), /ENOSPC/)
    assert.equal(attempts, 1)
    assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), {revision: 1}, 'A refused replace leaves the previous journal')
  } finally {t.mock.restoreAll(); syncBuiltinESMExports()}
})

// A service's IO connection acknowledges output while its start receipt reads
// the same process. The read used the backend's copy of the cursor, which lags
// an acknowledgement in flight, and the owner refused it; start receipts then
// came back without `ready`. A read without a cursor is at the owner's own.
test('an owned process is read at its current cursor while its output is being acknowledged', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-owner-cursor-')), owners = join(directory, 'owners')
  const computer = new LocalComputerResource('computer', environment, clock, undefined, undefined, owners)
  const handle = await computer.own('cursor-witness', {command: process.execPath, args: ['-e', `let n = 0; setInterval(() => process.stdout.write('line ' + (n++) + '\\n'), 10)`], cwd: directory, timeout: 20000, bytes: 65536})
  t.after(async () => {await handle.stop().catch(() => {}); await handle.done.catch(() => {}); await rm(directory, {recursive: true, force: true})})
  await handle.ready
  let cursor = handle.cursor, acknowledged = 0
  const signal = AbortSignal.timeout(15000)
  while (acknowledged < 20) {
    const page = await handle.observe(cursor, 1000, signal)
    if (page.cursor === cursor) continue
    // The acknowledgement and the independent read are in flight together.
    const [, current] = await Promise.all([handle.discard(page.cursor), handle.read()])
    assert.equal(current.state, 'running')
    cursor = page.cursor; acknowledged++
  }
})

// A builder read a command's output up to a cursor while it ran and was
// refused at that cursor once the command had exited: the retained journal
// was cut by size alone. Recovery must retain every producer position.
for (const consume of [false, true]) test(consume
  ? 'a consumed command prefix stays released and its remaining output stays readable after exit'
  : 'a cursor given while a command ran stays readable after it exited', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-owner-cuts-')), owners = join(directory, 'owners')
  const computer = new LocalComputerResource('computer', environment, clock, undefined, undefined, owners)
  const program = `process.stdout.write('first\\n'); process.stdin.resume(); process.stdin.once('end', () => process.stdout.write('second\\nthird\\n'))`
  const opening = computer.own('cut-witness', {command: process.execPath, args: ['-e', program], cwd: directory, timeout: 10000, bytes: 65536})
  t.after(async () => {
    try {const handle = await opening; await handle.stop(); await handle.done.catch(() => {})}
    finally {await computer.close(); await rm(directory, {recursive: true, force: true})}
  })
  const handle = await opening
  await handle.ready
  const early = await until(() => handle.read(), page => page.stdout.includes('first'))
  assert.equal(early.stdout.includes('third'), false, 'The observation was taken while the command ran')
  if (consume) await handle.discard(early.cursor)
  const attached = await computer.attach('cut-witness')
  assert.equal(attached.cursor, consume ? early.cursor : 0, 'A successor attaches to the live owner at its released cursor')
  await handle.write('', true, t.signal)
  await handle.done
  await attached.done
  let cursor = early.cursor, text = early.stdout
  for (;;) {
    const page = await handle.read(cursor)
    assert.equal(page.state, 'exited')
    text += page.stdout
    if (!page.more) {cursor = page.cursor; break}
    cursor = page.cursor
  }
  assert.equal(text, 'first\nsecond\nthird\n', 'Reading on from the given cursor returns exactly the rest')
  assert.deepEqual({stdout: (await handle.read(cursor)).stdout, more: (await handle.read(cursor)).more}, {stdout: '', more: false})
  await assert.rejects(async () => handle.read(cursor + 1000), /Invalid process output cursor/)
  const journal = await computer.inspect('cut-witness')
  assert.ok(journal, 'The original process retains its final journal')
  assert.equal(journal.offset, consume ? early.cursor : 0)
  assert.equal(journal.observation.stdout, consume ? 'second\nthird\n' : text, 'The final journal retains exactly the unconsumed suffix')
  await handle.discard(cursor)
  await clock.wait(2300)
  const ended = await computer.attach('cut-witness')
  await ended.done
  assert.equal(ended.cursor, cursor, 'A release after exit is retained before the owner leaves')
  assert.equal((await ended.read()).stdout, '')
})

test('persistent owner retains uncertain sandbox creation before a process handle exists', {skip: process.platform === 'win32'}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-owner-sandbox-')), owners = join(directory, 'owners')
  t.after(() => rm(directory, {recursive: true, force: true}))
  await writeFile(join(directory, 'docker'), `#!${process.execPath}
const args = process.argv.slice(2);
if (args[0] === 'info') console.log(JSON.stringify({OSType: 'linux', MemoryLimit: true, PidsLimit: true, CpuCfsQuota: true}));
else if (args[0] === 'image') console.log(JSON.stringify({Os: 'linux', Id: 'sha256:' + 'a'.repeat(64)}));
else if (args[0] === 'create') console.log('controlled missing creation identity');
else process.exitCode = 1;
`, {mode: 0o700})
  const sandbox = new DockerSandboxResource('sandbox', {image: 'sha256:' + 'a'.repeat(64)},
    {workspace: directory, environment: {PATH: directory, DOCKER_HOST: 'unix:///controlled-only-no-daemon.sock'}})
  const computer = new LocalComputerResource('computer', environment, clock, undefined, sandbox, owners)
  t.after(() => computer.close())
  await assert.rejects(computer.own('uncertain-sandbox', {command: 'node', cwd: directory, timeout: 5000, bytes: 1024}), OwnerUnavailable)
  const journal = await until(() => computer.inspect('uncertain-sandbox'), value => value?.finished === true)
  assert.match(journal!.cleanupFailure!, /no acknowledged container identity/)
  assert.equal(journal!.observation.state, 'unknown')
  const same = await computer.attach('uncertain-sandbox')
  assert.equal((await same.read()).state, 'unknown')
  await assert.rejects(same.done, /unconfirmed|unavailable|acknowledged/)
  await assert.rejects(same.stop(), /unconfirmed|unavailable|acknowledged/)
})
