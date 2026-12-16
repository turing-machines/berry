import assert from 'node:assert/strict'
import {readFile, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {test} from 'node:test'
import {PassThrough, Readable} from 'node:stream'
import {JsonLines} from '../utils/json-lines.ts'
import {serveStdio} from '../server/stdio.ts'
import {runCli, selectRuntime} from './fixtures/cli-process.ts'
import {launch} from './fixtures/cli-runtime.ts'
import {storageDirectory} from './fixtures/storage-directory.ts'

test('CLI clients control individual waits and retrieve published values and file bytes', {timeout: 90000}, async t => {
  const lifetime = await storageDirectory(t, 'berry-cli-ports-')
  const directory = lifetime.path
  const project = fileURLToPath(new URL('./fixtures/wire-agent/', import.meta.url))
  const host = await launch(lifetime, directory, project)
  await selectRuntime({BERRY_CONFIG_DIR: directory}, host.url)
  const command = async (args: string[], stdout?: (text: string) => void) => {
    const result = await runCli([...args, '--json'],
      {BERRY_CONFIG_DIR: directory, BERRY_SERVER_TOKEN: host.token}, {signal: t.signal, ...stdout && {stdout}})
    assert.equal(result.code, 0, result.errors)
    return result.output.trimEnd().split('\n').map(line => JSON.parse(line))
  }
  const start = (entry: string, input: string | null = null) => host.client.startSession({binding: host.entries[entry]!,
    requestId: entry + JSON.stringify(input).length, input, persist: true}, t.signal)
  const receipt = Promise.withResolvers<string>()
  const frames = new JsonLines(65536)
  const foreground = command(['run', host.entries.main!, '--persist'], text => {
    try {
      for (const line of frames.lines(text)) {
        const event = JSON.parse(line)
        if (event.type === 'admitted') receipt.resolve(event.value.sessionId)
      }
    } catch (error) {receipt.reject(error)}
  })
  // Admission identifies this run even when process startup is slow on the installed platform.
  const closed = await Promise.race([receipt.promise, foreground.then(() => {throw new Error('CLI exited before admission')})])
  await command(['session', 'input', 'close', closed])
  const all = await foreground
  const admission = all.find((e: {type: string}) => e.type === 'admitted')
  const finished = all.at(-1)
  assert.equal(admission.value.sessionId, closed)
  assert.deepEqual(finished, {type: 'outcome', value: {status: 'completed', value: 'closed'}})

  const [{sessionId: parent}] = await command(['session', 'start', host.entries.parent!, '--persist'])
  const child = await t.waitFor(async () => {
    const wait = (await host.client.readSession(parent, t.signal)).call.suspension?.wait
    assert.ok(wait?.operation === 'call')
    return wait.id
  }, {timeout: 15000})
  await command(['session', 'child', 'stop', parent, child])
  const outcome = (await command(['session', 'events', parent])).at(-1).value
  assert.equal(outcome.status, 'completed')
  assert.ok(['cancelled', 'unknown'].includes(outcome.value))

  const large = 'a'.repeat(72000), {sessionId} = await start('main', large)
  const bytes = Buffer.from([0, 255, 64]), path = join(directory, 'input.bin'), saved = join(directory, 'result.bin')
  await writeFile(path, bytes)
  await command(['session', 'input', 'write', sessionId, '--input', '{"file":null}', '--files', JSON.stringify([{at: '/file', path}])])
  const events = await command(['session', 'events', sessionId])
  const file = events.find(event => event.type === 'output')
  await command(['history', 'file', sessionId, file.position, file.value.file.$ref, saved])
  assert.deepEqual(await readFile(saved), bytes)
  const page = await host.client.history.readEntries(sessionId, {}, t.signal)
  const original = page.entries.find(entry => entry.type === 'call.input')
  assert.ok(original && typeof original.input === 'object' && original.input && '$ref' in original.input)
  assert.deepEqual(await command(['history', 'value', sessionId, original.position, String(original.input.$ref)]), [large])
})

test('a malformed frame gets a parse error while a broken input pipe preserves its I/O failure', {timeout: 5000}, async t => {
  const options = {requestBytes: 128, concurrency: 1, connect(): never {throw new Error('Unexpected session request')}}
  const malformed = new PassThrough()
  await assert.rejects(serveStdio(Readable.from([Buffer.from([0xe2])]), malformed, options, t.signal), {code: 'ERR_ENCODING_INVALID_ENCODED_DATA'})
  assert.equal(JSON.parse(malformed.read().toString()).error.code, -32700)

  const broken = new PassThrough(), output = new PassThrough(), fault = new Error('Pipe read failed')
  const serving = serveStdio(broken, output, options, t.signal)
  broken.destroy(fault)
  await assert.rejects(serving, error => error === fault)
  assert.equal(output.readableLength, 0)
})
