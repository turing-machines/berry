import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, readFile as readBytes, readdir, rm, symlink, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {prepareAttachments, publishAttachments} from '../components/acp/attachments.ts'
import {acpSessionSettings} from '../components/acp/session.ts'
import {Workspace} from '../adapters/workspace/workspace.ts'
import {retainFile} from '../machine/files.ts'
import {address, type Json} from '../machine/memory/value.ts'

const signal = () => new AbortController().signal
async function retained(bytes: Buffer, mediaType = 'application/pdf') {
  const values = new Map<string, Json>()
  const held = await retainFile(async value => {const id = address(value); values.set(id, value); return id},
    (async function* () {yield bytes})(), {mediaType, filename: 'report.pdf'})
  const memory = {get: async (id: string) => {assert.ok(values.has(id), 'Only captured Content can be read'); return values.get(id)!}}
  return {part: {file: held.file, bytes: bytes.length, mediaType, filename: 'report.pdf'}, memory, values, held}
}

test('binary documents and retained files reach native paths with exact bytes, safe names and no opaque base64 prompt', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-acp-files-')), workspace = new Workspace(root)
  t.after(async () => {await workspace.close(); await rm(root, {recursive: true, force: true})})
  const binary = Buffer.from('%PDF-1.4\n\x00\xff\n'), stored = await retained(Buffer.alloc(4 * 1048576, 0xe7))
  const parts = await prepareAttachments({parts: [{text: 'Read these files'},
    {mediaType: 'application/pdf', raw: binary.toString('base64'), filename: '../NUL:report.pdf'}, stored.part]},
    {promptCapabilities: {embeddedContext: true}}, stored.memory, signal())
  const evidence: Json[] = []
  const prompt = await publishAttachments(parts, workspace, 'one', {platform: process.platform, file: async path => path}, signal(), async item => {evidence.push(item)})
  const links = prompt.filter(part => part.type === 'resource_link')
  assert.equal(links.length, 2)
  assert.deepEqual(await readBytes(fileURLToPath(links[0]!.uri)), binary)
  assert.deepEqual(await readBytes(fileURLToPath(links[1]!.uri)), Buffer.alloc(4 * 1048576, 0xe7))
  assert.equal(links[0]!.name, '../NUL:report.pdf', 'Original name is display metadata only')
  assert.ok(fileURLToPath(links[0]!.uri).startsWith(join(root, '.berry-attachments')))
  assert.ok(!JSON.stringify(prompt).includes(binary.toString('base64')))
  assert.equal(evidence.length, 2)
  await assert.rejects(publishAttachments(parts, workspace, 'one', {platform: process.platform, file: async path => path}, signal(), async () => {}), /absent destination/)
  const win = await publishAttachments(parts.slice(1, 2), workspace, 'windows',
    {platform: 'win32', file: async () => 'C:\\Berry\\files\\a #é.pdf'}, signal(), async () => {})
  const first = win[0]!
  assert.equal(first.type === 'resource_link' && first.uri, 'file:///C:/Berry/files/a%20%23%C3%A9.pdf')
})

test('native-supported text and images stay embedded; unsupported media is delivered as a file', async () => {
  const text = {mediaType: 'text/plain', raw: Buffer.from('\ufeffcafé\r\n').toString('base64')}
  const image = {mediaType: 'image/png', raw: 'AQID'}
  const result = await prepareAttachments({parts: [text, image]}, {promptCapabilities: {embeddedContext: true, image: true}}, undefined, signal())
  assert.equal('type' in result[0]! && result[0].type, 'resource')
  assert.equal('type' in result[1]! && result[1].type, 'image')
  const fallback = await prepareAttachments({parts: [image, {mediaType: 'audio/wav', raw: 'AQID'}]}, {}, undefined, signal())
  assert.ok(fallback.every(part => !('type' in part)))
  // A comment on a selected area carries its Web Annotation as a data part,
  // which is no message on its own but belongs to the message it comes with.
  const annotation = {data: {type: 'Annotation', motivation: 'commenting'}, mediaType: 'application/ld+json;profile="http://www.w3.org/ns/anno.jsonld"'}
  const comment = await prepareAttachments({parts: [{text: 'Change this video'}, image, annotation]}, {promptCapabilities: {image: true}}, undefined, signal())
  assert.deepEqual(comment.map(part => 'type' in part && part.type), ['text', 'image', 'text'])
  assert.deepEqual(acpSessionSettings('s', {}, {}, false, true).attachments, ['link', 'image', 'audio', 'file'])
  assert.deepEqual(acpSessionSettings('s', {}, {}, false).attachments, ['link'], 'Earlier profiles retain their negotiation')
})

test('all attachment metadata and encodings validate before publication; references require scoped Content', async () => {
  const f = await retained(Buffer.from('document'))
  await assert.rejects(prepareAttachments({parts: [f.part]}, {}, undefined, signal()), /not available/)
  for (const part of [{...f.part, bytes: 1}, {...f.part, mediaType: 'text/plain'}, {...f.part, filename: 'other.pdf'}])
    await assert.rejects(prepareAttachments({parts: [part]}, {}, f.memory, signal()), /metadata/)
  // A file's size refuses nothing: a 101 MiB reference is prepared for delivery as it streams.
  const big = {...f.held.manifest, bytes: 101 * 1048576, chunks: Array.from({length: 101}, () => f.held.manifest.chunks[0]!)}
  const id = address(big); f.values.set(id, big)
  const prepared = await prepareAttachments({parts: [{...f.part, file: {$ref: id}, bytes: big.bytes}]}, {}, f.memory, signal())
  assert.equal(!('type' in prepared[0]!) && prepared[0]!.bytes, big.bytes)
  await assert.rejects(prepareAttachments({parts: [{mediaType: 'text/plain', raw: '/w=='}]},
    {promptCapabilities: {embeddedContext: true}}, undefined, signal()), /UTF-8/)
})

test('corrupt bytes, cancelled transfer and symlink destinations never publish a usable native attachment', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-acp-reject-')), workspace = new Workspace(root)
  t.after(async () => {await workspace.close(); await rm(root, {recursive: true, force: true})})
  const f = await retained(Buffer.from('original'))
  f.values.set(f.held.manifest.chunks[0]!.$ref, Buffer.from('tampered').toString('base64'))
  const parts = await prepareAttachments({parts: [f.part]}, {}, f.memory, signal())
  let exposed = 0
  await assert.rejects(publishAttachments(parts, workspace, 'corrupt', {platform: process.platform, file: async path => {exposed++; return path}}, signal(), async () => {}), /digest/)
  assert.equal(exposed, 0)
  const directory = join(root, '.berry-attachments', address('corrupt').slice(7))
  assert.deepEqual(await readdir(directory), [])
  const controller = new AbortController(); controller.abort()
  await assert.rejects(publishAttachments(parts, workspace, 'cancel', {platform: process.platform, file: async path => path}, controller.signal, async () => {}))
  if (process.platform !== 'win32') {
    await rm(join(root, '.berry-attachments'), {recursive: true})
    const outside = join(root, 'outside'); await writeFile(outside, 'unchanged')
    await symlink(root, join(root, '.berry-attachments'))
    await assert.rejects(publishAttachments(parts, workspace, 'link', {platform: process.platform, file: async path => path}, signal(), async () => {}))
    assert.equal(await readBytes(outside, 'utf8'), 'unchanged')
  }
})
