import assert from 'node:assert/strict'
import {mkdir, readdir, readFile, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {setTimeout as delay} from 'node:timers/promises'
import {fileURLToPath, pathToFileURL} from 'node:url'
import type {LocalAccess} from '../cli/local-endpoint.ts'
import type {Admission} from '../sdk/node/index.ts'
import {runCli} from '../tests/fixtures/cli-process.ts'
import {installedSDK} from './sdk-compatibility.ts'

type Binary = Readonly<{node: string; entry: string}>

// Exercise restart, request replay and original effect identity on the installed candidate.
export async function verifyCLIRestart(binary: Binary, directory: string, signal: AbortSignal) {
  const {Berry, ApiError} = await import(pathToFileURL(installedSDK(binary.entry)).href) as typeof import('../sdk/node/index.ts')
  const profile = join(directory, 'profile'), project = join(directory, 'agent')
  await mkdir(project, {recursive: true})
  const client = (args: string[], lifetime = signal) => runCli(args, {BERRY_CONFIG_DIR: profile, BERRY_AUTO_UPDATE: '0',
    BERRY_CLI_EXECUTABLE: '', BERRY_CLI_NODE: binary.node, BERRY_CLI_ENTRY: binary.entry}, {cwd: directory, signal: lifetime})
  const run = async (...args: string[]) => {
    const result = await client([...args, '--json'])
    assert.equal(result.code, 0, args.join(' ') + '\n' + result.errors)
    return JSON.parse(result.output.trim().split('\n').at(-1)!)
  }
  const echo = fileURLToPath(new URL('../examples/echo/berry.json', import.meta.url))
  const effects = join(directory, 'effects')
  await mkdir(effects)
  const startRuntime = () => run('runtime', 'start', '--workspace', effects)
  let completed = false
  try {
    await run('runtime', 'use', 'local')
    await startRuntime()
    const entrypoint = join(project, 'main.mjs')
    await writeFile(join(project, 'berry.json'), JSON.stringify({name: 'restart', main: 'main.mjs#main'}))
    await writeFile(entrypoint, `export async function main(input, ctx) {
  const write = await ctx.call('files_write', {path: crypto.randomUUID(), content: input})
  const outcome = await write.wait()
  if (outcome.status !== 'completed') throw new Error(JSON.stringify(outcome))
  return {resume, state: null, wait: {operation: "io.read"}}
}
export function resume(step) { return step.message.value }`)
    const built = await run('build', echo, '-o', join(directory, 'echo.tgz'))
    const deployed = await run('deploy', echo)
    assert.equal(deployed.digest, built.sha256)
    const start = () => run('run', deployed.name, '--input', '{"name":"upgrade"}')
    assert.deepEqual((await start()).value, {status: 'completed', value: {message: 'Hello, upgrade!'}})
    const {name: binding, digest} = await run('deploy', project)
    const request = {binding, input: 'before', requestId: 'upgrade-run', persist: true}
    const endpoint = async (): Promise<LocalAccess> => JSON.parse(await readFile(join(profile, 'runtime/connection.json'), 'utf8'))
    const {url, token, store} = await endpoint()
    assert.ok(store, 'The producer must use a persistent store')
    // The transport witnesses the acknowledgement but the released application never receives it.
    let admission: Admission | undefined
    const caller = new Berry({url, token}, undefined, async (url, init) => {
      const response = await fetch(url, init)
      if (response.status !== 202) return response
      admission = await response.json() as Admission
      throw new TypeError('Connection lost after admission')
    })
    try {
      await assert.rejects(caller.startSession(request, signal),
        (error: unknown) => error instanceof ApiError && error.problem.domain === 'transport')
    } finally {caller.dispose()}
    assert.ok(admission, 'The producer must acknowledge the original request')
    const {sessionId: id} = admission
    const waiting = async () => {
      for (;;) {
        const view = await run('session', 'read', id)
        if (view.status === 'waiting-for-input' || view.status === 'waiting') return
        assert.ok(!view.call.outcome, JSON.stringify(view.call.outcome))
        await delay(50, undefined, {signal})
      }
    }
    await waiting()
    const originalCall = (await run('session', 'read', id)).call.id
    const history = await run('history', 'entries', id)
    assert.ok(history.entries.length)
    const retained = async () => {
      const page = await run('session', 'list', '--sort', 'updated')
      const saved = page.items.filter((item: {persist: boolean}) => item.persist)
      assert.equal(saved.length, 1, 'Missing previously saved session')
      assert.equal(saved[0].id, id, 'The catalog must retain the admitted session identity')
      assert.equal((await run('session', 'read', saved[0].id)).call.id, originalCall)
      const current = await run('history', 'entries', id)
      assert.deepEqual(current.entries.slice(0, history.entries.length), history.entries)
    }
    await run('runtime', 'stop')
    const inspection = await client(['--inspect-store', store])
    assert.equal(inspection.code, 0, 'Candidate refused the retained session: ' + inspection.errors)
    // Exercise the packaged candidate's real --inspect-store gate against frozen historical stores.
    for (const fixture of ['build-10511-v2.sql', 'schema-v1.sql']) {
      const frozen = join(directory, fixture + '.sqlite')
      const sql = await readFile(fileURLToPath(new URL('../tests/fixtures/storage-corpus/' + fixture, import.meta.url)), 'utf8')
      const db = new DatabaseSync(frozen)
      try {db.exec(sql)} finally {db.close()}
      const corpusInspection = await client(['--inspect-store', frozen])
      assert.equal(corpusInspection.code, 0, `Candidate refused frozen corpus ${fixture}: ${corpusInspection.errors}`)
    }
    await startRuntime()
    assert.deepEqual((await start()).value, {status: 'completed', value: {message: 'Hello, upgrade!'}})
    await retained()
    const before = (await run('session', 'read', id)).updatedAt
    const successor = new Berry(await endpoint())
    try {
      const replay = await successor.startSession(request, signal)
      assert.deepEqual(replay, admission, 'Replay must return the original session and receipt')
      await assert.rejects(successor.startSession({...request, input: 'changed'}, signal),
        (error: unknown) => error instanceof ApiError && error.problem.status === 409)
      assert.equal((await successor.readSession(id, signal)).updatedAt, before, 'Replaying admission must preserve activity')
      // Replace the package while the old execution waits. Its original caller
      // must still finish that execution, while new admissions see the replacement.
      await writeFile(entrypoint, 'export function main() {return "replacement"}')
      const replacement = await run('deploy', project)
      assert.notEqual(replacement.digest, digest)
      const fresh = await run('run', binding, '--input', 'null')
      assert.deepEqual(fresh.value, {status: 'completed', value: 'replacement'})
      await run('session', 'input', 'write', id, '--input', 'after', '--request-id', 'upgrade-input')
      const outcome = await run('session', 'events', id)
      assert.deepEqual(outcome.value, {status: 'completed', value: 'after'})
      const after = await successor.readSession(id, signal)
      assert.deepEqual(after.call.outcome, outcome.value, 'The candidate endpoint must own the completed call')
      assert.equal(after.persist, true)
      assert.ok(after.updatedAt !== null && Number.isSafeInteger(after.updatedAt) && after.updatedAt >= after.call.createdAt)
      assert.ok(before === null || after.updatedAt > before)
    } finally {successor.dispose()}
    await retained()
    const files = await readdir(effects)
    assert.equal(files.length, 1, 'Recovery must not repeat an effect committed before suspension')
    assert.equal(await readFile(join(effects, files[0]!), 'utf8'), 'before')
    completed = true
  } finally {
    // The private profile may still have a host even after a failed assertion.
    const result = await client(['runtime', 'stop'], AbortSignal.timeout(30000))
    if (result.code !== 0 && !result.errors.includes('Local runtime is stopped')) {
      if (completed) throw new Error(result.errors)
      console.error(result.errors)
    }
  }
}
