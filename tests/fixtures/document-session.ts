import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtemp, mkdir, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import type {TestContext} from 'node:test'
import {SystemClock} from '../../adapters/clock/system.ts'
import {SQLiteStore} from '../../adapters/storage/sqlite.ts'
import {fileRead} from '../../adapters/files/read.ts'
import {fileTransfers} from '../../adapters/workspace/retained-files.ts'
import {packageLimits} from '../../host/package-limits.ts'
import {sqliteWriterTimeoutMs} from '../../host/execution-limits.ts'
import {Workspace} from '../../adapters/workspace/workspace.ts'
import {contentParts} from '../../adapters/models/content.ts'
import {History} from '../../runtime/history/history.ts'
import {failure, type Outcome} from '../../runtime/control/outcome.ts'
import type {BindingDefinition} from '../../runtime/linking/binding.ts'
import type {Attachment} from '../../runtime/memory/attachment.ts'
import type {Reference} from '../../runtime/memory/reference.ts'
import type {Value} from '../../runtime/memory/value.ts'
import {Runtime} from '../../runtime/runtime.ts'

// One admitted root receives actual file uploads and delegates each operation
// through normal child admission. SQL counts accepted physical assets only.
export async function documentSession(t: TestContext, selected: ReadonlyMap<string, BindingDefinition>) {
  const dir = await mkdtemp(join(tmpdir(), 'berry-document-session-')), directory = join(dir, 'workspace')
  const resources = new AsyncDisposableStack()
  t.after(() => resources.disposeAsync())
  resources.defer(() => rm(dir, {recursive: true, force: true}))
  await mkdir(directory)
  const path = join(dir, 'original.sqlite'), workspace = new Workspace(directory)
  resources.defer(() => workspace.close())
  const store = await SQLiteStore.open(path, {entries: 1000, valueBytes: 40 << 20, pending: 100, timeoutMs: sqliteWriterTimeoutMs})
  resources.defer(() => store.close())
  const inventory = new DatabaseSync(path, {readOnly: true})
  resources.defer(() => inventory.close())
  const facilities = new Map([...selected, fileRead, ...fileTransfers(workspace, packageLimits)])
  const operations = [...facilities.values()].map(binding => binding.id)
  const root: BindingDefinition = {id: 'document', body: null, imports: Object.fromEntries(operations.map(name => [name, name])), executor: {
    async release() {}, async execute(ctx) {
      for (;;) {
        const message = await ctx.io.read()
        if (message.done) return {status: 'completed', value: null}
        const {operation, input} = message.value as {operation: string; input: Value}
        let result: Outcome
        try {
          if (operation === 'offer') result = {status: 'completed', value: input}
          else if (operation === 'project') {
            const parts = await contentParts(input, ['image'], 128 << 20, ctx)
            const pixel = typeof parts !== 'string' && parts.find(part => 'source' in part)
            if (!pixel || !('source' in pixel) || !('raw' in pixel.source)) throw new Error('Missing provider image')
            result = {status: 'completed', value: {mediaType: pixel.mime.essence, raw: pixel.source.raw}}
          } else result = await (await ctx.call(operation, input)).wait()
        } catch (error) {result = {status: 'failed', value: failure(error)}}
        await ctx.io.write(result)
      }
    }}}
  const runtime = new Runtime({id: 'documents', identify: randomUUID, clock: new SystemClock(), history: new History('documents', store, store.limits),
    limits: {calls: 200, sessions: 4, dispatches: 4, valueBytes: 8 << 20, receipts: 200, cleanupMs: 2000, io: {bytes: 8 << 20, messages: 32}},
    bindings: [root, ...facilities.values()]})
  resources.defer(async () => {await runtime.close()})
  const entry = async (scope: string, create = true) => {
    const client = runtime.connect({scope, entries: [root.id], permissions: [root.id, ...operations, ...(create ? ['content_retain'] : [])],
      deadline: Date.now() + 180000})
    const accepted = await client.startSession({binding: root.id, input: null, requestId: randomUUID(), persist: true}, undefined, {attach: true})
    const session = accepted.attachment!
    resources.defer(() => client.dispose())
    return async (operation: string, input: Value, attachment?: Attachment): Promise<Outcome> => {
      await client.writeSessionInput(accepted.sessionId, {value: {operation, input}, requestId: randomUUID(), files: attachment && [attachment]}, t.signal)
      const result = await session.read(t.signal)
      assert.equal(result.done, false)
      return result.value as Outcome
    }
  }
  const request = await entry('owner')
  async function invoke(operation: string, input: Value): Promise<Value> {
    const result = await request(operation, input)
    assert.equal(result.status, 'completed', JSON.stringify(result.value))
    return result.value
  }
  async function offer(bytes: Uint8Array, filename: string, mediaType: string, submit = request): Promise<Reference> {
    const result = await submit('offer', null, {at: '/input', filename, mediaType, bytes: bytes.length, source: (async function*() {yield bytes})()})
    assert.equal(result.status, 'completed')
    return result.value as Reference
  }
  async function bytes(file: Reference) {
    const chunks: Buffer[] = []
    let offset: number | null = 0
    while (offset !== null) {
      const piece = await invoke('files.read', {file, offset, length: 1 << 20, encoding: 'base64'}) as {data: string; range: {next: number | null}}
      chunks.push(Buffer.from(piece.data, 'base64'))
      offset = piece.range.next
    }
    return Buffer.concat(chunks)
  }
  return {directory, request, invoke, offer, bytes, entry, get retained() {
    return Number(inventory.prepare('SELECT count(*) n FROM file_assets').get()!.n)
  }}
}
