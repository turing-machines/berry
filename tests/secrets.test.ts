import {HttpServiceDriver} from '../composition/http-service.ts'
import {ProcessServiceDriver} from '../components/computer/service.ts'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, readFile, rm, writeFile} from 'node:fs/promises'
import {existsSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {SecretVault} from './fixtures/secrets.ts'
import {SecretGuard, validateEnvironment} from '../adapters/secrets/environment.ts'
import {LocalComputerResource} from '../components/computer/resource.ts'
import {Processes} from '../components/computer/processes.ts'
import {Workspace} from '../adapters/workspace/workspace.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {Hosting} from '../composition/hosting.ts'
import {compose} from '../composition/compose.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'

const secret = 'fixture-credential-do-not-record'
const call = {id: 'secret-test', signal: new AbortController().signal}

test('custody encrypts values, authorizes exact destinations, sees rotation and refuses corrupted ciphertext', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-secrets-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const vault = new SecretVault(join(directory, 'custody'))
  await vault.set('CREDENTIAL', secret, ['process'], 'Fixture credential')
  assert.equal((await readFile(join(vault.directory, 'vault'))).includes(Buffer.from(secret)), false)
  assert.deepEqual(await vault.list(), [{name: 'CREDENTIAL', uses: ['process'], hint: 'Fixture credential'}])
  await assert.rejects(vault.use('CREDENTIAL', 'mcp:https://example.com/mcp'), /unavailable/)
  const reopened = new SecretVault(vault.directory)
  assert.equal((await reopened.use('CREDENTIAL', 'process')).value, secret)
  await vault.set('CREDENTIAL', secret + '-rotated', ['process'])
  assert.equal((await reopened.use('CREDENTIAL', 'process')).value, secret + '-rotated')
  await vault.remove('CREDENTIAL')
  await assert.rejects(reopened.use('CREDENTIAL', 'process'), /unavailable/)
  await vault.set('CREDENTIAL', secret, ['process'])
  const sealed = await readFile(join(vault.directory, 'vault')); sealed[sealed.length - 1]! ^= 1
  await writeFile(join(vault.directory, 'vault'), sealed)
  await assert.rejects(vault.list(), /authenticated/)
  await assert.rejects(vault.set('SECOND', 'new-value', ['process']), /authenticated/)
})

test('exact-value filtering spans all chunk boundaries without changing unrelated text', () => {
  for (let split = 0; split <= secret.length + 4; split++) {
    const guard = new SecretGuard([secret]), stream = guard.stream(), input = 'pre:' + secret + ':post'
    assert.equal(stream.write(input.slice(0, split)) + stream.write(input.slice(split)) + stream.end(), 'pre:[secret withheld]:post')
    assert.equal(guard.text('ordinary output'), 'ordinary output')
  }
  const stream = new SecretGuard(['abc', 'abcdef']).stream()
  assert.equal(stream.write('a') + stream.write('bcdef:ab') + stream.write('c!') + stream.end(), '[secret withheld]:[secret withheld]!')
})

test('commands and services share credential injection and filtered output; denied use has no process effect', async t => {
  assert.throws(() => validateEnvironment([{value: 'literal'} as never]), /Each environment/)
  assert.throws(() => validateEnvironment([{name: 'TOKEN', value: 'literal', extra: true} as never]), /Each environment/)
  const directory = await mkdtemp(join(tmpdir(), 'berry-secret-process-')), workspacePath = join(directory, 'workspace')
  await mkdir(workspacePath)
  const workspace = new Workspace(workspacePath), vault = new SecretVault(join(directory, 'custody')), clock = new SystemClock()
  await vault.set('CREDENTIAL', secret, ['process'])
  await vault.set('DENIED', secret + '-denied', ['mcp:https://example.com/mcp'])
  const computer = new LocalComputerResource('computer', {PATH: process.env.PATH ?? '', ...(process.env.SystemRoot ? {SystemRoot: process.env.SystemRoot} : {})}, clock, vault)
  const processes = new Processes(workspace, clock, computer)
  const machine = await compose(new MemoryStore(), [], 1), hosting = new Hosting(machine, clock, [new HttpServiceDriver(machine, clock), new ProcessServiceDriver(machine, clock, workspace, computer, [])], [])
  t.after(async () => {await hosting.resource.close?.(); await machine.close(); await processes.close(); await workspace.close(); await rm(directory, {recursive: true, force: true})})
  const fragments: unknown[] = []
  const result = await processes.exec({command: process.execPath, args: ['-e', 'const value=process.env.TOKEN;process.stdout.write(value.slice(0,5));setTimeout(()=>process.stdout.write(value.slice(5)+":ok"),10)'],
    environment: [{name: 'TOKEN', secret: 'CREDENTIAL'}]}, {...call, port: {
    emit: async fragment => {fragments.push(fragment); return fragments.length}, emitBatch: async () => [], receive: async () => {throw new Error('No input')},
  }})
  assert.equal(result.isError, false)
  assert.equal((result.content as {stdout: string}).stdout, '[secret withheld]:ok')
  assert.equal(JSON.stringify(fragments).includes(secret), false)
  const denied = await processes.exec({command: process.execPath, args: ['-e', 'require("fs").writeFileSync("marker","dispatched")'],
    environment: [{name: 'TOKEN', secret: 'DENIED'}]}, call)
  assert.equal(denied.isError, true)
  assert.equal(existsSync(join(workspacePath, 'marker')), false)
  const service = hosting.bindings.find(binding => binding.id === "machine.service.start")!
  assert.ok('tool' in service)
  const started = await service.tool.execute({name: 'Credential fixture', command: process.execPath, args: ['-e', 'console.log(process.env.TOKEN)'],
    environment: [{name: 'TOKEN', secret: 'CREDENTIAL'}]}, {...call, id: 'service-secret'})
  assert.equal(started.isError, false)
  await hosting.resource.close?.()
  assert.equal(Buffer.from(await machine.export()).includes(Buffer.from(secret)), false)
})
