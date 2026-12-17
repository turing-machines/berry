import {test} from 'node:test'
import {randomBytes} from 'node:crypto'
import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {cp, mkdir, mkdtemp, readFile, rm, writeFile, stat} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {promisify} from 'node:util'
import {setTimeout as wait} from 'node:timers/promises'
import {spawn as terminal} from 'node-pty'
import {berryEntry, installCLI, readCLICommand, updateCLI, updateInstalledCLI} from '../cli/installation.ts'
import {installedBuild} from '../host/build.ts'
import {packageTarget, targetPlatform} from '../adapters/distribution/release.ts'
import {isLink, scan} from '../adapters/distribution/package.ts'
import {Feed} from '../adapters/distribution/feed.ts'
import {databaseLease, databaseLeaseHeld} from '../adapters/storage/sqlite-lease.ts'
import {RepositoryFixture} from '../evals/fixtures/repository.ts'
import {LocalEndpoint} from '../cli/local-endpoint.ts'
import {Berry} from '../sdk/client/api.ts'

const execute = promisify(execFile)

test('standalone CLI activates authenticated updates, continues once and preserves workspaces and the installation after refusal, failure or offline use', {timeout: 240000}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-cli-update-'))
  const previousProfile = process.env.BERRY_CONFIG_DIR
  const profile = join(root, 'profile')
  process.env.BERRY_CONFIG_DIR = profile
  t.after(() => {if (previousProfile === undefined) delete process.env.BERRY_CONFIG_DIR; else process.env.BERRY_CONFIG_DIR = previousProfile})
  const repository = new RepositoryFixture(join(root, 'repository'))
  await repository.open()
  let offline = false
  t.after(async () => {
    if (!offline) await repository.close()
    await rm(root, {recursive: true, force: true})
  })
  const base = join(root, 'installed [Berry]'), bin = join(root, 'commands [Berry]')
  const windows = process.platform === 'win32', node = windows ? 'node.exe' : 'node'
  const revision = (build: number) => String(build).repeat(40)
  const packageOf = async (build: number) => {
    const directory = join(base, String(build)), sources = join(directory, 'node_modules/@berry/cli')
    await mkdir(join(sources, 'cli'), {recursive: true})
    await writeFile(join(directory, 'build.json'), JSON.stringify({build, revision: revision(build)}))
    await writeFile(join(directory, 'repository.json'), JSON.stringify(repository.source))
    const commands = {berry: 'cli/main.js', 'berry-langgraph': 'cli/langgraph.js'}
    await writeFile(join(sources, 'package.json'), JSON.stringify({type: 'module', bin: commands}))
    for (const [name, entry] of Object.entries(commands)) {
      await writeFile(join(sources, entry), `import {fileURLToPath} from 'node:url'
import {appendFile} from 'node:fs/promises'
import {cliVersion, readCLICommand, updateInstalledCLI} from ${JSON.stringify(pathToFileURL(resolve('cli/installation.ts')).href)}
import {readCommand} from ${JSON.stringify(pathToFileURL(resolve('cli/arguments.ts')).href)}
import {commands, options} from ${JSON.stringify(pathToFileURL(resolve('cli/help.ts')).href)}
const root = fileURLToPath(new URL('../', import.meta.url)), args = process.argv.slice(2)
if (args[0] === 'runtime' || args[0] === '--serve-local') {
  const {runCLI} = await import(${JSON.stringify(pathToFileURL(resolve('cli/main.ts')).href)})
  await runCLI(args)
} else {
  const invocation = ${JSON.stringify(name)} === 'berry' ? await readCLICommand(args, root)
    : await readCommand(args, commands, options, () => cliVersion(${JSON.stringify(name)}, root))
  if (invocation) {
    if (invocation.command === 'update') console.log(JSON.stringify(await updateInstalledCLI(root, AbortSignal.timeout(30000))))
    else {
      await appendFile(${JSON.stringify(join(root, 'commands.jsonl'))}, JSON.stringify({build: ${build}, args}) + '\\n')
      console.log(${build})
    }
  }
}
`)
      await writeFile(join(directory, name), '#!/bin/sh\nexec "$(dirname "$0")/node" "$(dirname "$0")/node_modules/@berry/cli/' + entry + '" "$@"\n', {mode: 0o755})
      await writeFile(join(directory, name + '.cmd'), '@echo off\r\n"%~dp0node.exe" "%~dp0node_modules\\@berry\\cli\\' + entry.replaceAll('/', '\\') + '" %*\r\n')
    }
    // The fixture publishes two signed builds. Only changed.bin needs a
    // chunk delta. A small POSIX executable still exercises argv, signals and
    // hard-link reuse without hashing and compressing Node for each build.
    if (windows) await cp(process.execPath, join(directory, node))
    else {
      const executable = "'" + process.execPath.replaceAll("'", "'\\''") + "'"
      await writeFile(join(directory, node), '#!/bin/sh\nexec ' + executable + ' "$@"\n', {mode: 0o755})
    }
    return directory
  }
  const first = await packageOf(1), next = await packageOf(2)
  const originalBytes = randomBytes(1024 * 1024), updatedBytes = Buffer.from(originalBytes)
  updatedBytes[updatedBytes.length / 2] = updatedBytes[updatedBytes.length / 2]! ^ 1
  await writeFile(join(first, 'changed.bin'), originalBytes)
  await writeFile(join(next, 'changed.bin'), updatedBytes)
  await installCLI(first, bin, t.signal)
  const env = {...process.env, BERRY_CONFIG_DIR: profile, BERRY_AUTO_UPDATE: '1'}
  const launch = async (name = 'berry', args = ['session', 'read', 'test-session']) => {
    const file = join(bin, name + (windows ? '.cmd' : ''))
    const result = await execute(windows ? 'cmd.exe' : file, windows ? ['/d', '/c', file, ...args] : args,
      {windowsHide: true, signal: t.signal, env})
    return result.stdout.trim()
  }
  const interact = async (answer: string | readonly [string, string] | undefined, args = ['session', 'read', 'test-session'], environment = env) => {
    // cmd /c reparses a quoted executable when later arguments also contain
    // quotes. Resolve the installed launcher from cwd, as an interactive shell does.
    const file = windows ? 'berry.cmd' : join(bin, 'berry')
    const child = terminal(windows ? 'cmd.exe' : file, windows ? ['/d', '/c', file, ...args] : args,
      {cwd: bin, env: {...environment, TERM: 'xterm'}, cols: 100, rows: 30, useConptyDll: true})
    const cancel = () => child.kill()
    t.signal.addEventListener('abort', cancel, {once: true})
    let output = '', consumed = 0
    const answers = typeof answer === 'string' ? [answer] : [...answer ?? []]
    child.onData(chunk => {
      output += chunk
      if (answers.length && /update now\? \[y\/N\]/i.test(output.slice(consumed))) {
        consumed = output.length
        child.write(answers.shift()!)
      }
    })
    try {
      const code = await new Promise<number>(resolve => child.onExit(result => resolve(result.exitCode)))
      return {code, output, answered: consumed > 0}
    } finally {
      t.signal.removeEventListener('abort', cancel)
      // ConPTY's output worker outlives the shell unless its owner releases it.
      child.kill()
    }
  }
  assert.equal(await launch(), '1')
  assert.equal(await launch('berry', ['-v']), 'berry build 1 (111111111111)')
  const data = join(base, 'user-data')
  await writeFile(data, 'Retained user data')
  const files = join(root, 'release')
  await mkdir(files)
  await cp(next, join(files, 'runtime'), {recursive: true})
  await writeFile(join(files, 'berry.tar.gz'), 'Bootstrap bytes must never be downloaded by an update')
  await repository.seed({id: 'cli', version: '1', build: 2, revision: revision(2)}, [{target: packageTarget(process.platform, process.arch), root: files}])
  for (const args of [['-v'], ['-h'], ['session', 'read', 'test-session', '-j']]) {
    const result = await interact(undefined, args)
    assert.equal(result.code, 0, result.output)
    assert.doesNotMatch(result.output, /Update now/)
  }
  assert.equal(await launch(), '1', 'Piped commands never install or ask for input')
  await assert.rejects(stat(join(base, 'checked')), {code: 'ENOENT'})
  const declined = await interact('\r', [])
  assert.equal(declined.code, 0, declined.output)
  assert.ok(declined.answered, declined.output)
  assert.match(declined.output, /build 1 → 2/)
  assert.match(declined.output, /skip and run build 1/)
  assert.equal(await launch(), '1')
  assert.equal((await interact(undefined)).code, 0, 'The same update is not offered on every command')
  const workspace = join(env.BERRY_CONFIG_DIR, 'workspace')
  await mkdir(workspace, {recursive: true})
  const retained = join(workspace, 'retained.txt')
  await writeFile(retained, 'Retained runtime workspace')
  const platform = targetPlatform(packageTarget(process.platform, process.arch))
  const chunkNames = async (root: string) => (await scan(root, platform)).manifest.entries
    .flatMap(entry => isLink(entry) ? [] : entry.chunks.map(([name]) => name))
  const held = new Set(await chunkNames(first))
  const missing = new Set((await chunkNames(next)).filter(name => !held.has(name)))
  const chunk = Feed.prototype.chunk, requests: string[] = [], interrupted = new AbortController()
  let interrupt = true
  const acquisition = t.mock.method(Feed.prototype, 'chunk', async function(this: Feed, name: string, signal: AbortSignal) {
    assert.ok(missing.has(name), 'Updates fetch neither bootstrap archives nor chunks already installed')
    requests.push(name)
    const bytes = await chunk.call(this, name, signal)
    if (interrupt) {interrupt = false; interrupted.abort(new Error('Interrupted update'))}
    return bytes
  })
  await assert.rejects(updateCLI(base, interrupted.signal), /Interrupted update/)
  assert.equal(await launch(), '1', 'An interrupted acquisition cannot select an incomplete CLI')
  assert.deepEqual(await readFile(join(first, 'changed.bin')), originalBytes)
  // A signed candidate that cannot inspect an existing stopped profile must
  // leave both the profile bytes and the selected launcher in place.
  const runtime = join(profile, 'runtime'), database = join(runtime, 'runtime.sqlite')
  await mkdir(runtime, {recursive: true})
  await writeFile(database, 'retained profile fixture')
  await assert.rejects(updateCLI(base, t.signal), /current build remains selected/)
  assert.equal(await readFile(database, 'utf8'), 'retained profile fixture')
  assert.equal(await launch(), '1')
  await rm(database)
  // Interrupt after preparation. The next two updates must inspect and select
  // that same candidate once, under the installation lease in both paths.
  const activating = new AbortController(), whileStopped = LocalEndpoint.whileStopped.bind(LocalEndpoint)
  const activation = t.mock.method(LocalEndpoint, 'whileStopped', (...args: Parameters<typeof whileStopped>) => {
    assert.ok(databaseLeaseHeld(join(base, 'update.lock')), 'Activation must own the installation lease')
    if (args[0] === activating.signal) {
      activating.abort(new Error('Interrupted activation'))
      activating.signal.throwIfAborted()
    }
    return whileStopped(...args)
  })
  await assert.rejects(updateCLI(base, activating.signal), /Interrupted activation/)
  const prepared = JSON.parse(await readFile(join(base, 'pending'), 'utf8'))
  const updates = await Promise.all([updateCLI(base, t.signal), updateCLI(base, t.signal)])
  assert.equal(activation.mock.callCount(), 2)
  activation.mock.restore()
  acquisition.mock.restore()
  assert.deepEqual(new Set(requests), missing, 'Every missing chunk is fetched through the existing feed')
  const installed = join(base, (await readFile(join(base, 'current'), 'utf8')).trim())
  assert.equal(installed, join(base, prepared.directory))
  assert.deepEqual(await readFile(join(installed, 'changed.bin')), updatedBytes)
  assert.equal((await stat(join(installed, node))).ino, (await stat(join(first, node))).ino,
    'An unchanged runtime binary is reused as a hard link')
  assert.deepEqual(updates, [{installed: {build: 2, revision: revision(2)}}, {installed: {build: 2, revision: revision(2)}}])
  assert.equal(await launch(), '2')
  await installCLI(first, bin, t.signal)
  assert.equal(await launch(), '2', 'An older bootstrap must preserve the signed update selection')
  const selectFirstFixture = () => writeFile(join(base, 'current'), '1\n')
  await selectFirstFixture()
  // A recent command check must not suppress the next interactive Shell launch.
  await rm(join(root, 'commands.jsonl'))
  const skipped = await interact('n\r', [])
  assert.ok(skipped.answered, skipped.output)
  assert.equal(skipped.code, 0, skipped.output)
  const upgraded = await interact('y\r', [])
  assert.ok(upgraded.answered, upgraded.output)
  assert.equal(upgraded.code, 0, upgraded.output)
  assert.match(upgraded.output, /Using Berry build 2/)
  assert.deepEqual((await readFile(join(root, 'commands.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line)),
    [{build: 1, args: []}, {build: 2, args: []}], 'Skip and update must each start Shell exactly once in the chosen build')
  await selectFirstFixture()
  const beforeCancel = await readFile(join(root, 'commands.jsonl'), 'utf8')
  const cancelled = await interact('\x03', [])
  assert.ok(cancelled.answered, 'The installed CLI must offer an update before the client can cancel it')
  assert.equal(cancelled.code, 130, cancelled.output)
  assert.equal(await readFile(join(root, 'commands.jsonl'), 'utf8'), beforeCancel, 'Cancelling the prompt must not execute the command')
  assert.equal(await launch(), '1')
  await rm(join(base, 'checked'))
  await rm(join(root, 'commands.jsonl'), {force: true})
  const args = ['run', 'agent with spaces', '-i', '{"name":"Ada"}', '--background']
  const accepted = await interact('y\r', args)
  assert.equal(accepted.code, 0, accepted.output)
  assert.ok(accepted.answered)
  assert.match(accepted.output, /\[#+\] 100%/)
  assert.match(accepted.output, /Using Berry build 2/)
  assert.deepEqual((await readFile(join(root, 'commands.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line)),
    [{build: 2, args}], 'The original arguments execute exactly once in the newly installed CLI')
  assert.equal(await launch(), '2')
  assert.equal(await launch('berry-langgraph'), '2')
  assert.equal(await launch('berry-langgraph', ['--version']), 'berry-langgraph build 2 (222222222222)')
  assert.equal(await launch('berry', ['--version']), 'berry build 2 (222222222222)')
  // A prepared update can survive a reboot with no worker. The foreground
  // command can finish it even when the installation cannot open a worker log.
  await selectFirstFixture()
  await writeFile(join(base, 'pending'), JSON.stringify(prepared))
  await mkdir(join(base, 'update.log'))
  const manual = JSON.parse(await launch('berry', ['-j', 'update']))
  assert.deepEqual(manual.installed, {build: 2, revision: revision(2)})
  await rm(join(base, 'update.log'), {recursive: true})
  const release = await databaseLease(join(base, 'update.lock'), t.signal)
  try {
    await assert.rejects(updateInstalledCLI(join(installed, 'node_modules/@berry/cli'), AbortSignal.timeout(50)),
      /Berry update timed out\. Run berry update again to resume\./)
  } finally {release()}
  assert.deepEqual(JSON.parse(await launch('berry', ['-j', 'update'])), manual)
  assert.equal(await readFile(retained, 'utf8'), 'Retained runtime workspace')
  assert.equal((await installedBuild(first))?.build, 1, 'An update must retain executable trees held by existing processes')
  assert.equal(await readFile(data, 'utf8'), 'Retained user data')
  // Declining interruption returns the shell. The worker selects the signed
  // build once volatile work finishes, then the same durable call accepts input.
  await selectFirstFixture()
  const project = resolve('tests/fixtures/wire-agent')
  const host = JSON.parse(await launch('berry', ['runtime', 'start', project, '--store', join(root, 'saved.sqlite'), '--json']))
  try {
    const client = new Berry(await LocalEndpoint.read())
    t.after(() => client.dispose())
    const memory = await client.startSession({binding: host.entries.main, input: null, requestId: 'memory'}, t.signal)
    await assert.rejects(readCLICommand(['--relocate-install', base, join(root, 'Berry')], join(next, 'node_modules/@berry/cli')), /Finish active local sessions/)
    const saved = await client.startSession({binding: host.entries.main, input: null, requestId: 'saved', persist: true}, t.signal)
    await installCLI(next, bin, t.signal)
    assert.equal(await launch(), '1', 'Reinstallation must defer to the runtime holding volatile work')
    assert.deepEqual(JSON.parse(await launch('berry', ['update', '--json'])), {pending: {build: 2, revision: revision(2)}})
    const deferred = await interact('n\r', ['update'])
    assert.ok(deferred.answered, deferred.output)
    assert.equal(deferred.code, 0, deferred.output)
    assert.match(deferred.output, /build 1 → 2\.[\s\S]*Interrupt it and update now\?/)
    assert.match(deferred.output, /"pending":\{"build":2/)
    const queued = await interact('n\r', [])
    assert.equal(queued.code, 0, queued.output)
    assert.match(queued.output, /Interrupt it and update now\?/)
    assert.match(queued.output, /Running Berry build 1/)
    assert.equal(await launch('berry', ['--version']), 'berry build 1 (111111111111)')
    assert.equal((await LocalEndpoint.read()).url, host.url)
    assert.deepEqual(JSON.parse(await launch('berry', ['update', '--json'])), {pending: {build: 2, revision: revision(2)}})
    await client.writeSessionInput(memory.sessionId, {value: 'finish', requestId: 'finish'}, t.signal)
    while (await stat(join(base, 'pending'), {throwIfNoEntry: false})) await wait(100, undefined, {signal: t.signal})
    assert.equal(await launch('berry', ['--version']), 'berry build 2 (222222222222)')
    const resumed = new Berry(await LocalEndpoint.read())
    t.after(() => resumed.dispose())
    await resumed.writeSessionInput(saved.sessionId, {value: 'after restart', requestId: 'continue'}, t.signal)
    const events = await Array.fromAsync(resumed.streamSessionEvents(saved.sessionId, {}, t.signal))
    assert.deepEqual(events.at(-1)?.value, {status: 'completed', value: 'after restart'})
    const active = await resumed.startSession({binding: host.entries.main, input: null, requestId: 'interrupt'}, t.signal)
    const unchanged = await interact('n\r', ['update'])
    assert.equal(unchanged.code, 0, unchanged.output)
    assert.equal(unchanged.answered, false, unchanged.output)
    assert.doesNotMatch(unchanged.output, /update available|interrupt|\[y\/N\]/i)
    assert.equal((await resumed.readSession(active.sessionId, t.signal)).id, active.sessionId)
    await selectFirstFixture()
    const immediate = await interact(['y\r', 'yes\r'], [])
    assert.ok(immediate.answered, immediate.output)
    assert.equal(immediate.code, 0, immediate.output)
    assert.match(immediate.output, /build 1 → 2\.[\s\S]*Interrupt it and update now\?/)
    assert.match(immediate.output, /Using Berry build 2/)
    assert.equal(await launch('berry', ['--version']), 'berry build 2 (222222222222)')
    // The already shipped launcher probes download/--help with piped stdio.
    // Its failure must leave the old selection live and hand off the update.
    await selectFirstFixture()
    const running = new Berry(await LocalEndpoint.read())
    t.after(() => running.dispose())
    const outstanding = await running.startSession({binding: host.entries.main, input: null, requestId: 'bootstrap'}, t.signal)
    const staging = join(base, 'download')
    // A preceding activation can still own its worker lease when the legacy
    // launcher probes the next candidate under the installation lock.
    const retire = await databaseLease(join(base, 'worker.lock'), t.signal)
    const unlock = await databaseLease(join(base, 'update.lock'), t.signal)
    try {
      await cp(next, staging, {recursive: true})
      await assert.rejects(execute(join(staging, node), [await berryEntry(staging), '--help'], {windowsHide: true, env, signal: t.signal}), /Update queued/)
    } finally {retire(); unlock()}
    while (!await stat(join(base, 'pending'), {throwIfNoEntry: false})) await wait(100, undefined, {signal: t.signal})
    await running.writeSessionInput(outstanding.sessionId, {value: 'finish', requestId: 'finish'}, t.signal)
    while (await stat(join(base, 'pending'), {throwIfNoEntry: false})) await wait(100, undefined, {signal: t.signal})
    assert.equal(await launch('berry', ['--version']), 'berry build 2 (222222222222)')
    assert.ok(await LocalEndpoint.current(), 'The updater must restore the managed listener before completing')
    assert.equal((await installedBuild(staging))?.build, 2, 'The bootstrap retains its own executable tree')
  } finally {if (await LocalEndpoint.current()) await launch('berry', ['runtime', 'stop'])}
  const current = await readFile(join(base, 'current'), 'utf8')
  await repository.seed({id: 'cli', version: '1', build: 3, revision: revision(3)}, [{target: packageTarget(process.platform, process.arch), root: files}])
  await rm(join(base, 'checked'))
  const disabled = await interact(undefined, [], {...env, BERRY_AUTO_UPDATE: '0'})
  assert.equal(disabled.code, 0, disabled.output)
  assert.doesNotMatch(disabled.output, /Update now/)
  const refused = await interact('y\r')
  assert.equal(refused.code, 0, refused.output)
  assert.match(refused.output, /differs from its authenticated release/)
  assert.match(refused.output, /Continuing with the installed version/)
  await assert.rejects(updateCLI(base, t.signal), /differs from its authenticated release/)
  assert.equal(await readFile(join(base, 'current'), 'utf8'), current)
  assert.equal(await launch(), '2')
  await repository.close()
  offline = true
  await assert.rejects(updateCLI(base, t.signal))
  await rm(join(base, 'checked'))
  const unavailable = await interact(undefined, [])
  assert.equal(unavailable.code, 0, unavailable.output)
  assert.doesNotMatch(unavailable.output, /Update now/)
  assert.match(unavailable.output, /Using Berry build 2/)
  assert.deepEqual(await updateCLI(base, t.signal, {check: 'hourly', confirm: async () => {throw new Error('Offline retries are rate limited')}}),
    {installed: {build: 2, revision: revision(2)}})
  assert.equal(await launch(), '2')
  assert.equal((await readCLICommand(['session', 'read', 'test-session'], join(root, 'source/node_modules/@berry/cli')))?.command, 'session read')
  await assert.rejects(updateInstalledCLI(join(root, 'source/node_modules/@berry/cli'), t.signal), /package manager/)
  const moved = join(root, 'Berry')
  const retainedRepository = await readFile(join(base, 'repository.json'), 'utf8')
  await installCLI(join(base, current.trim()), join(base, 'bin'), t.signal)
  await writeFile(join(base, 'bin/user-command'), 'retained')
  await readCLICommand(['--relocate-install', base, moved], join(next, 'node_modules/@berry/cli'))
  assert.equal(await stat(base, {throwIfNoEntry: false}), undefined)
  assert.equal(await readFile(join(moved, 'repository.json'), 'utf8'), retainedRepository)
  assert.equal(await stat(join(moved, 'bin', windows ? 'berry.cmd' : 'berry'), {throwIfNoEntry: false}), undefined)
  assert.equal(await readFile(join(moved, 'bin/user-command'), 'utf8'), 'retained')
  await installCLI(join(moved, current.trim()), bin, t.signal)
  assert.equal(await launch('berry', ['--version']), 'berry build 2 (222222222222)')
})
