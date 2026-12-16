import assert from 'node:assert/strict'
import {test} from 'node:test'
import {join} from 'node:path'
import {mkdir, readFile, readdir, writeFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {runCli, selectRuntime} from './fixtures/cli-process.ts'
import {launch} from './fixtures/cli-runtime.ts'
import {storageDirectory} from './fixtures/storage-directory.ts'

test('echo explains its required input and runs on the same runtime after correction', {timeout: 60000}, async t => {
  const directory = await storageDirectory(t, 'berry-echo-input-')
  const profile = directory.path
  const host = await launch(directory, profile)
  const cwd = fileURLToPath(new URL('../examples/echo/', import.meta.url))
  const run = (...args: string[]) => runCli(args, {BERRY_CONFIG_DIR: profile}, {cwd, signal: t.signal})
  await selectRuntime({BERRY_CONFIG_DIR: profile}, 'local', cwd)
  for (const args of [['run', '.'], ['MAIN.mjs#echo'], ['run', '.', '--input', '[]']]) {
    const refused = await run(...args)
    assert.equal(refused.code, 2, refused.errors)
    assert.match(refused.errors, /required fields: "name"/)
    assert.match(refused.errors, /--input @file\.json/)
    assert.doesNotMatch(refused.errors, /unavailable|Reference:|--request-id/)
  }
  const wrong = await run('run', '.', '--input', '{"name":123}')
  assert.equal(wrong.code, 2, wrong.errors)
  assert.match(wrong.errors, /name must be string/)
  for (const [input, action] of [['{name:Ada}', /valid JSON.*double quotes/], ['@missing.json', /missing\.json.*Check the path/]] as const) {
    const malformed = await run('run', '.', '--input', input)
    assert.equal(malformed.code, 2, malformed.errors)
    assert.match(malformed.errors, action)
  }
  const source = join(profile, 'retain.mjs')
  await writeFile(source, `export async function inspect(_, ctx) {
    const file = await (await ctx.call('files_retain', {path: 'input.json', filename: 'input.json', mediaType: 'application/json'})).wait()
    return file.value.bytes
  }`)
  const retained = await run('run', source + '#inspect', '--workspace', '.')
  assert.equal(retained.code, 0, retained.errors)
  assert.equal(Number(retained.output), (await readFile(join(cwd, 'input.json'))).length)
  const archive = join(profile, 'echo.tgz')
  const built = await run('build', '.', '--output', archive, '--json')
  assert.equal(built.code, 0, built.errors)
  const checked = await run('check', archive, '--json')
  assert.equal(checked.code, 0, checked.errors)
  assert.equal(JSON.parse(checked.output).sha256, JSON.parse(built.output).sha256)
  const corrected = await run('run', archive, '--input', '@input.json')
  assert.equal(corrected.code, 0, corrected.errors)
  assert.deepEqual(JSON.parse(corrected.output), {message: 'Hello, Ada!'})
  const saved = await run('run', '.', '--input', '@input.json', '--persist')
  assert.equal(saved.code, 0, saved.errors)
  const id = /^Started session ([0-9a-f]{12})$/.exec(saved.errors.trimEnd())?.[1]
  assert.ok(id, saved.errors)
  const stored = await run('session', 'list', '--json')
  assert.equal(stored.code, 0, stored.errors)
  assert.ok(JSON.parse(stored.output).items.some((item: {id: string; persist: boolean}) =>
    /^sha256:[0-9a-f]{64}$/.test(item.id) && item.id.startsWith('sha256:' + id) && item.persist))
  const shown = await run('session', 'read', id)
  assert.equal(shown.code, 0, shown.errors)
  assert.equal(shown.output.split('\n')[0], 'Session ' + id)
  const events = await run('session', 'events', id)
  assert.equal(events.code, 0, events.errors)
  assert.match(events.output, /Hello, Ada!/)
  assert.ok(!events.output.includes('"type":"output"'), 'Echo returned a value without writing to its output port')
  for (const command of [['session', 'read'], ['history', 'entries']]) {
    const result = await run(...command, id, '--json')
    assert.equal(result.code, 0, result.errors)
    assert.match(result.output, /Hello, Ada!/)
  }
  await host.stop()
  const restarted = await run('runtime', 'start', '--port', new URL(host.url).port, '--json')
  assert.equal(restarted.code, 0, restarted.errors)
  directory.after(async () => {
    const stopped = await runCli(['runtime', 'stop'], {BERRY_CONFIG_DIR: profile}, {cwd})
    assert.equal(stopped.code, 0, stopped.errors)
  })
  assert.equal(JSON.parse(restarted.output).url, host.url)
  const search = await run('history', 'search', id, 'Ada', '--json')
  assert.equal(search.code, 0, search.errors)
  assert.match(search.output, /Ada/)
  const deleted = await run('session', 'delete', id, '--json')
  assert.equal(deleted.code, 0, deleted.errors)
  const gone = await run('session', 'read', id)
  assert.notEqual(gone.code, 0)
  assert.match(gone.errors, /no session matches/i)
})

test('a session fork uses the files at its position, a replacement package and an independent checkout', {timeout: 60000}, async t => {
  const directory = await storageDirectory(t, 'berry-fork-')
  const cwd = directory.path, env = {BERRY_CONFIG_DIR: cwd}
  const source = join(cwd, 'package'), workspace = join(cwd, 'work'), input = join(workspace, 'note')
  await mkdir(source)
  await mkdir(workspace)
  await writeFile(input, 'before')
  await writeFile(join(source, 'berry.json'), JSON.stringify({name: 'example.revise', main: 'MAIN.mjs#main'}))
  const build = (prefix: string) => writeFile(join(source, 'MAIN.mjs'), `export async function main(_, ctx) {
    const file = await (await ctx.call('files_read_text', {path: 'note'})).wait()
    await (await ctx.call('files_write', {path: 'note', version: file.value.version, content: 'saved'})).wait()
    const saved = await (await ctx.call('files_read_text', {path: 'note'})).wait()
    return '${prefix}' + file.value.content + '/' + saved.value.content
  }`)
  await build('original/')
  const host = await launch(directory, cwd)
  const run = async (...args: string[]) => {
    const result = await runCli([...args, '--json'], env, {cwd, signal: t.signal})
    assert.equal(result.code, 0, result.errors)
    return result.output
  }
  await run('run', source, '--workspace', workspace, '--record-workspace', '--request-id', 'example')
  const [{id}] = JSON.parse(await run('session', 'list')).items
  assert.equal(await readFile(input, 'utf8'), 'saved')
  const page = await host.client.history.readEntries(id, {}, t.signal)
  const at = page.entries.find(e => e.binding === 'files.write' && e.type === 'call.outcome')!
  await writeFile(input, 'today')
  await build('revised/')
  const {sessionId} = JSON.parse(await run('session', 'fork', id, '--from', at.position, '--binding', source, '--allow-effects'))
  const events = await Array.fromAsync(host.client.streamSessionEvents(sessionId, {}, t.signal))
  assert.deepEqual(events.at(-1), {type: 'outcome', value: {status: 'completed', value: 'revised/before/saved'}})
  await run('session', 'delete', id)
  const history = JSON.parse(await run('history', 'entries', sessionId, '--ancestors'))
  assert.equal(history.entries.length, page.entries.length)
  const {sessionId: leaf} = await host.client.forkSession(sessionId, {position: history.entries[1].position,
    mode: 'call', allowEffects: true}, t.signal)
  await run('session', 'delete', sessionId)
  const result = await Array.fromAsync(host.client.streamSessionEvents(leaf, {}, t.signal))
  const last = result.at(-1)
  assert.ok(last?.type === 'outcome' && last.value.status === 'completed')
  assert.equal((last.value.value as {content: string}).content, 'before')
  await run('session', 'delete', leaf)
  assert.equal(await readFile(input, 'utf8'), 'today')
  assert.deepEqual(await readdir(join(cwd, 'runtime', 'branches')), [])
})

test('project selection keeps operator credentials on the chosen runtime', {timeout: 60000}, async t => {
  const directory = await storageDirectory(t, 'berry-selection-')
  const cwd = directory.path, env = {BERRY_CONFIG_DIR: cwd}
  const host = await launch(directory, cwd)
  const run = (args: string[], input?: string) => runCli([...args, '--json'], env, {cwd, signal: t.signal, ...(input && {input})})
  const current = JSON.parse((await run(['runtime', 'current'])).output)
  assert.equal(current.kind, 'local')
  const listed = JSON.parse((await run(['runtime', 'list'])).output)
  assert.deepEqual(listed.map((row: {id: string}) => row.id), [current.id])
  assert.equal(listed[0].status, 'running')
  const key = 'TEST_SECRET', value = 'private-value'
  const set = await run(['runtime', 'secret', 'set', key], value)
  assert.equal(set.code, 0, set.errors)
  assert.ok(!(set.output + set.errors).includes(value))
  await selectRuntime(env, host.url, cwd)
  const denied = await run(['runtime', 'secret', 'remove', key])
  assert.notEqual(denied.code, 0)
  assert.match(denied.errors, /BERRY_MANAGEMENT_TOKEN/)
  const [selection] = await readdir(join(cwd, 'projects'))
  const file = join(cwd, 'projects', selection!)
  const invalid = JSON.stringify({workspace: 'other', runtime: current.id})
  await writeFile(file, invalid)
  const refused = await run(['runtime', 'secret', 'set', key], value)
  assert.notEqual(refused.code, 0)
  assert.match(refused.errors, /runtime use local/)
  assert.equal(await readFile(file, 'utf8'), invalid)
  await selectRuntime(env, 'local', cwd)
  const config = await run(['runtime', 'config'])
  assert.equal(config.code, 0, config.errors)
  assert.ok(!config.output.includes(value))
  const remove = await run(['runtime', 'secret', 'remove', key])
  assert.equal(remove.code, 0, remove.errors)
  await host.stop()
})

test('a new package builds and local Echo evaluations produce comparable reports without a provider', {timeout: 60000}, async t => {
  const {path} = await storageDirectory(t, 'berry-author-')
  const cwd = join(path, 'project')
  await mkdir(cwd)
  const run = async (...args: string[]) => {
    const result = await runCli([...args, '--json'], {BERRY_CONFIG_DIR: path}, {cwd, signal: t.signal})
    assert.equal(result.code, 0, result.errors)
    return JSON.parse(result.output)
  }
  await run('init')
  const source = await run('check'), built = await run('build')
  assert.equal(built.sha256, source.sha256)
  assert.ok((await readFile(built.file)).length > 0)
  const echo = fileURLToPath(new URL('../examples/echo/', import.meta.url))
  const evaluate = () => run('eval', echo, '--output-dir', join(path, 'results'))
  const first = await evaluate(), second = await evaluate()
  assert.equal(first.status, 'pass')
  assert.notEqual(first.reportPath, second.reportPath)
  const comparison = await run('eval', 'compare', first.reportPath, second.reportPath)
  assert.equal(comparison.cases[0].change, 'unchanged')
})
