import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {AnthropicComponent} from '../components/anthropic/component.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { models } from '../composition/models.ts'
import { parseRoutine } from '../native/parse.ts'
import { composeRoutines } from '../composition/native.ts'
import { isMediaPart, modality, readContent } from '../machine/ports/content.ts'
import { encode } from '../machine/memory/value.ts'
import { userContent as openrouter } from '../components/openrouter/content.ts'
import { userContent as anthropic } from '../components/anthropic/content.ts'
import { MemoryStore } from '../adapters/stores/memory.ts'
import type { Json } from '../machine/memory/value.ts'
import { setup, limits } from './helpers.ts'
import { compactUntil, summaryInput } from '../machine/context/compaction.ts'
import { Context } from '../machine/context/context.ts'
import {references} from '../machine/memory/memory.ts'
import {acpSessionPrompt} from '../components/acp/session.ts'

const source = [new OpenRouterComponent(), new AnthropicComponent()]
const image = { parts: [{ text: 'Read this chart.' }, { mediaType: 'image/png', raw: 'AAAA' }] }
const audio = { parts: [{ mediaType: 'audio/wav', raw: 'AAAA' }] }

test('retained file parts preserve Content edges and present explicit unobserved references to models', () => {
  const part = {mediaType: 'video/mp4', filename: 'reference.mp4', bytes: 104857600, file: {$ref: 'sha256:' + 'a'.repeat(64)}}
  const value = {parts: [{text: 'Use this reference'}, part]}
  assert.deepEqual(readContent(value), value)
  assert.deepEqual([...references(value)], [part.file.$ref])
  for (const compile of [openrouter, anthropic]) {
    const projected = compile(value, ['text']) as {type: string; text: string}[]
    assert.equal(projected[1]!.type, 'text')
    assert.equal(JSON.parse(projected[1]!.text).recorded_media.file.$ref, part.file.$ref)
    assert.match(projected[1]!.text, /not a recognition result/)
  }
  assert.equal(acpSessionPrompt(value, {})[1]!.type, 'text')
  for (const malformed of [{...part, raw: 'AAAA'}, {...part, url: 'https://example.test'}, {...part, bytes: -1},
    {...part, file: {$ref: 'not-content'}}, {...part, file: {...part.file, access: true}}]) {
    assert.throws(() => readContent({parts: [malformed]}), /Invalid retained file/)
  }
})

test('a data part is content a model and an agent read as its JSON text, never as media', () => {
  const data = {'@context': 'http://www.w3.org/ns/anno.jsonld', type: 'Annotation',
    target: [{type: 'SpecificResource', source: {type: 'resource_link', uri: 'notes.md', name: 'notes.md'}}]}
  const part = {data, mediaType: 'application/ld+json;profile="http://www.w3.org/ns/anno.jsonld"'}, value = {parts: [{text: 'Rename this'}, part]}
  assert.deepEqual(readContent(value), value)
  assert.deepEqual(readContent({parts: [{data: null}]}), {parts: [{data: null}]})
  assert.equal(modality(part), 'text')
  assert.equal(isMediaPart(part), false)
  // A model that reads only text reads it; no provider receives a part it has no form for.
  for (const compile of [openrouter, anthropic]) assert.deepEqual(compile(value, ['text']), [{type: 'text', text: 'Rename this'}, {type: 'text', text: encode(data)}])
  assert.deepEqual(acpSessionPrompt(value, {})[1], {type: 'text', text: encode(data)})
  for (const malformed of [{data, raw: 'AAAA'}, {data, filename: 'annotation.json'}, {data, mediaType: 'not a media type'}])
    assert.throws(() => readContent({parts: [malformed]}))
})

test('content accepts open MIME types and rejects malformed, ambiguous or credential-bearing media', () => {
  assert.deepEqual(readContent({ parts: [{ mediaType: 'application/vnd.example.data', raw: 'AAAA' }] })?.parts.length, 1)
  assert.equal(readContent({ amount: 12 }), undefined)
  assert.ok(readContent({ parts: [{ mediaType: 'video/mp4', raw: 'AAAA'.repeat(200000) }] }))
  for (const input of [
    { parts: [] }, { parts: [{ raw: 'AAAA' }] }, { parts: [{ mediaType: 'image/png', raw: 'invalid' }] },
    { parts: [{ mediaType: 'image/png', raw: 'AB==' }] },
    { parts: [{ text: 'a', raw: 'AAAA' }] }, { parts: [{ mediaType: 'image/png', raw: 'AAAA', url: 'https://example.com/a' }] },
    { parts: [{ mediaType: 'image/png', url: 'file:///tmp/a' }] },
    { parts: [{ mediaType: 'image/png', url: 'https://secret@example.com/a' }] },
  ]) assert.throws(() => readContent(input))
})

test('media diagnostics identify the part and required representation without echoing supplied bytes', () => {
  assert.throws(() => readContent({parts: [{text: 'Analyze'}, {type: 'image', base64: 'PRIVATE_MEDIA'}]}), error => {
    assert.ok(error instanceof Error)
    assert.match(error.message, /parts\[1\].*mediaType.*raw.*url/)
    assert.match(error.message, /received fields: type, base64/)
    assert.doesNotMatch(error.message, /PRIVATE_MEDIA/)
    return true
  })
})

test('MIME validity and concrete model transport support remain separate', () => {
  const input = {parts: [{mediaType: 'Image/PNG; profile="PreserveMe"', raw: 'AAAA'}]}
  assert.deepEqual(readContent(input), input)
  for (const compile of [openrouter, anthropic]) {
    assert.throws(() => compile(input, ['image']), /adapter does not implement MIME parameters/)
    assert.deepEqual(compile({parts: [{mediaType: 'Image/PNG', raw: 'AAAA'}]}, ['image']), compile({parts: [{mediaType: 'image/png', raw: 'AAAA'}]}, ['image']))
  }
  assert.throws(() => readContent({parts: [{mediaType: 'image/png; profile', raw: 'AAAA'}]}), /parts\[0\]\.mediaType.*parameter/)
  assert.deepEqual(input.parts[0], {mediaType: 'Image/PNG; profile="PreserveMe"', raw: 'AAAA'})
})

test('model boundaries refuse misplaced native media before inference rather than stringify bytes', () => {
  const media = {mediaType: 'image/png', raw: 'AAAA'}
  for (const compile of [openrouter, anthropic]) {
    for (const input of [media, {image: media, note: 'Inspect'}, {nested: [{parts: [media]}]}]) {
      assert.throws(() => compile(input, ['text', 'image']), error => {
        assert.ok(error instanceof Error)
        assert.match(error.message, /Native media at.*outside.*envelope/)
        assert.match(error.message, /parts/)
        assert.doesNotMatch(error.message, /AAAA/)
        return true
      })
    }
    const literal = {parts: [{text: JSON.stringify(media)}]}
    assert.deepEqual(compile(literal, ['text']), [{type: 'text', text: JSON.stringify(media)}])
    assert.equal(compile({image: 'a label', amount: 42}, ['text']), '{"amount":42,"image":"a label"}')
  }
  for (const connection of ['openrouter-minimax-m3-stream', 'anthropic-haiku']) {
    const catalog = models(source, {openrouter: 'fixture', anthropic: 'fixture'}, async () => {
      assert.fail('Invalid model content must not issue provider IO')
    }, [connection])
    const model = catalog.resolve({select: {operation: 'generation'}}, {operation: 'generation', tools: false, structured_output: false})
    assert.ok('generation' in model)
    assert.throws(() => model.generation.prepare({instructions: 'Inspect the image', input: {image: media}, tools: [], turns: []}, model.settings), /outside.*envelope/)
  }
})

test('compaction passes original media to its summarizer without converting it to base64 prose', () => {
  const context = new Context({ selection: { start: 0 }, turns: [0, 1, 2].map(index => ({ id: `turn-${index}`,
    response: { status: 'completed' as const, text: 'Observed', calls: [], continuation: null, metadata: null, usage: { total_tokens: 500 } },
    results: [], ...(index === 1 ? { messages: [{ id: 'media', content: image }] } : {}) })) })
  assert.equal(compactUntil(context, { max_tokens: 100, keep_turns: 0 }), 3)
  const summary = summaryInput(context, 1, 'Review input', image) as string
  assert.equal(summary.includes('AAAA'), false)
  assert.ok(summary.includes('image/png'))
  assert.deepEqual(context.turns[1]!.messages![0]!.content, image)
  const parts = readContent(summaryInput(context, 3, 'Review input', image))!.parts
  assert.deepEqual(parts[1], image.parts[1])
  assert.ok('text' in parts[0]! && !parts[0].text.includes('AAAA'))
})

test('provider compilers encode media without describing, fetching or dropping it', () => {
  const content = { parts: [...image.parts, ...audio.parts, { mediaType: 'video/mp4', raw: 'AAAA' },
    { mediaType: 'application/pdf', raw: 'AAAA', filename: 'invoice.pdf' }] }
  assert.deepEqual(openrouter(content, ['text', 'image', 'audio', 'video', 'file']), [
    { type: 'text', text: 'Read this chart.' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
    { type: 'input_audio', input_audio: { data: 'AAAA', format: 'wav' } },
    { type: 'video_url', video_url: { url: 'data:video/mp4;base64,AAAA' } },
    { type: 'file', file: { filename: 'invoice.pdf', file_data: 'data:application/pdf;base64,AAAA' } },
  ])
  assert.deepEqual(anthropic(image, ['text', 'image']), [{ type: 'text', text: 'Read this chart.' },
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }])
  assert.deepEqual(anthropic({ parts: [{ mediaType: 'application/pdf', url: 'https://example.com/a.pdf' }] }, ['file']),
    [{ type: 'document', source: { type: 'url', url: 'https://example.com/a.pdf' } }])
  assert.throws(() => openrouter(image, ['text']), /does not accept image/)
  assert.throws(() => anthropic(audio, ['audio']), /does not implement/)
  assert.throws(() => openrouter({ parts: [{ mediaType: 'audio/wav', url: 'https://example.com/a.wav' }] }, ['audio']), /inline bytes/)
  assert.throws(() => openrouter({ parts: [{ mediaType: 'application/x-unknown', raw: 'AAAA' }] }, ['file']), /does not implement/)
  assert.equal(openrouter({ amount: 12 }, ['text']), '{"amount":12}')
  // A person's text file reaches the model as its text, never as a refused file type.
  const notes = { parts: [{ mediaType: 'text/plain; charset=utf-8', raw: Buffer.from('Pick blue.').toString('base64'), filename: 'notes.txt' }] }
  assert.deepEqual(openrouter(notes, ['file']), [{ type: 'text', text: '<document>\n<source>notes.txt</source>\n<document_content>\nPick blue.\n</document_content>\n</document>' }])
  assert.deepEqual(anthropic(notes, ['file']), [{ type: 'document', source: { type: 'text', media_type: 'text/plain', data: 'Pick blue.' }, title: 'notes.txt' }])
  assert.throws(() => openrouter({ parts: [{ mediaType: 'text/plain', raw: Buffer.from([0xff, 0xfe]).toString('base64') }] }, ['file']), /not valid UTF-8/)
})

test('tool screenshots retain their call identity and compile as images through both provider SDKs', async () => {
  for (const provider of ['openrouter', 'anthropic']) {
    let sent: any
    const connection = provider === 'openrouter' ? 'openrouter-haiku' : 'anthropic-haiku'
    const catalog = models(source, { openrouter: 'fixture', anthropic: 'fixture' }, async (_, init) => {
      sent = JSON.parse(String(init!.body))
      return Response.json(provider === 'openrouter'
        ? { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'Observed' } }] }
        : { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Observed' }] })
    }, [connection])
    const model = catalog.resolve({ select: { operation: 'generation', input_modalities: ['image'] } },
      { operation: 'generation', tools: true, structured_output: false })
    assert.ok('generation' in model)
    const response = { status: 'tool_calls' as const, text: '', calls: [{ id: 'screen', name: 'screenshot', args: {} }],
      usage: { total_tokens: 500 }, metadata: null, continuation: provider === 'openrouter'
        ? { role: 'assistant', content: null, tool_calls: [{ id: 'screen', type: 'function', function: { name: 'screenshot', arguments: '{}' } }] }
        : [{ type: 'tool_use', id: 'screen', name: 'screenshot', input: {} }] }
    const turn = { id: 'turn', response, results: [{ id: 'screen', outcome: { status: 'completed' as const, content: image } }] }
    const request = model.generation.prepare({ instructions: 'Read the screenshot.', tools: [
      { name: 'screenshot', description: 'Screenshot', input: { type: 'object' }, output: { type: 'object' } },
    ], turns: [turn] }, model.settings)
    await model.generation.execute(request, { id: 'inference', signal: AbortSignal.timeout(1000) })
    const result = sent.messages.at(-1)
    if (provider === 'openrouter') {
      assert.equal(result.tool_call_id, 'screen')
      assert.deepEqual(result.content, openrouter(image, ['text', 'image']))
    } else {
      assert.equal(result.content[0].tool_use_id, 'screen')
      assert.deepEqual(result.content[0].content, anthropic(image, ['text', 'image']))
    }
    assert.equal(compactUntil(new Context({ turns: [turn], selection: { start: 0 } }), { max_tokens: 100, keep_turns: 0 }), 1)
  }
})

test('unsupported tool media is explicitly projected while supported parts and original evidence survive', async () => {
  for (const provider of ['openrouter', 'anthropic']) {
    const connection = provider === 'openrouter' ? 'openrouter-deepseek-v4.1-flash' : 'anthropic-haiku'
    const catalog = models(source, { openrouter: 'fixture', anthropic: 'fixture' }, async () => { throw new Error('Preparation does not send') }, [connection])
    const model = catalog.resolve({ select: { operation: 'generation' } }, { operation: 'generation', tools: true, structured_output: false })
    assert.ok('generation' in model)
    const media = { parts: [{ text: 'Exact file metadata' }, { mediaType: 'image/png', raw: 'AAAA' },
      { mediaType: provider === 'openrouter' ? 'application/pdf' : 'image/svg+xml', raw: 'cHJlc2VydmU=', filename: 'document' }] }
    const snapshot = JSON.stringify(media)
    const response = { status: 'tool_calls' as const, text: '', calls: [{ id: 'read', name: "computer.read_media", args: {} }],
      usage: null, metadata: null, continuation: provider === 'openrouter'
        ? { role: 'assistant', content: null, tool_calls: [{ id: 'read', type: 'function', function: { name: "computer.read_media", arguments: '{}' } }] }
        : [{ type: 'tool_use', id: 'read', name: "computer.read_media", input: {} }] }
    const input = { instructions: 'Read the file.', tools: [], turns: [{ response,
      results: [{ id: 'read', outcome: { status: 'completed' as const, content: media } }] }] }
    const prepared = model.generation.prepare(input, model.settings) as any
    const message = prepared.body.messages.at(-1)
    const parts = provider === 'openrouter' ? message.content : message.content[0].content
    assert.equal(provider === 'openrouter' ? message.tool_call_id : message.content[0].tool_use_id, 'read')
    assert.deepEqual(parts.slice(0, 2), (provider === 'openrouter' ? openrouter : anthropic)({ parts: media.parts.slice(0, 2) }, ['text', 'image']))
    assert.match(parts[2].text, /Media omitted from model context/)
    assert.match(parts[2].text, /document/)
    assert.equal(JSON.stringify(prepared).includes('cHJlc2VydmU='), false, 'Unsupported bytes are not disguised as text')
    assert.equal(JSON.stringify(media), snapshot, 'Projection cannot change accepted Tool evidence')
    assert.throws(() => model.generation.prepare({ ...input, turns: [], input: media }, model.settings), /does not accept|does not implement/)
    assert.throws(() => model.generation.prepare({ ...input, turns: [{ ...input.turns[0]!, results: [
      { id: 'read', outcome: { status: 'completed', content: { parts: [{ mediaType: 'image/png', raw: 'invalid' }] } } },
    ] }] }, model.settings), /Invalid base64/)
  }
})

test('inspection of another media invocation keeps its fields exact and shows its media as media for both model protocols', () => {
  for (const provider of ['openrouter', 'anthropic']) {
    const connection = provider === 'openrouter' ? 'openrouter-deepseek-v4.1-flash' : 'anthropic-haiku'
    const model = models(source, {openrouter: 'fixture', anthropic: 'fixture'}, async () => {
      throw new Error('Preparation must not dispatch')
    }, [connection]).resolve({select: {operation: 'generation'}}, {operation: 'generation', tools: true, structured_output: false})
    const report = {executionId: 'observed', input: image, outcome: {status: 'failed', content: 'Invalid image'}}
    const response = {status: 'tool_calls' as const, text: '', calls: [{id: 'inspect', name: "machine.execution.observe", args: {execution: 'observed'}}],
      usage: null, metadata: null, continuation: provider === 'openrouter'
        ? {role: 'assistant', content: null, tool_calls: [{id: 'inspect', type: 'function', function: {name: "machine.execution.observe", arguments: '{"execution":"observed"}'}}]}
        : [{type: 'tool_use', id: 'inspect', name: "machine.execution.observe", input: {execution: 'observed'}}]}
    const prepared = model.generation.prepare({instructions: 'Inspect the result and repair failures.', tools: [], turns: [{response,
      results: [{id: 'inspect', outcome: {status: 'completed', content: report}}]}]}, model.settings) as any
    const last = prepared.body.messages.at(-1)
    const parts = provider === 'openrouter' ? last.content : last.content[0].content
    const [text, note] = parts[0].text.split('\n\n')
    assert.deepEqual(JSON.parse(text), {...report, input: {parts: [image.parts[0], {attached: 1, mediaType: 'image/png'}]}},
      'Inspection fields stay exact; the media value is named by its place')
    assert.match(note, /media part n that follows/)
    assert.equal(parts.length, 2)
    assert.ok(JSON.stringify(parts[1]).includes('AAAA'), 'The inspected image follows as media')
    assert.equal(parts[0].text.includes('AAAA'), false)
    assert.throws(() => model.generation.prepare({instructions: 'Inspect', input: report, tools: [], turns: []}, model.settings), /outside.*envelope/)
  }
})

test('native initial media and queued media compile through the SDK, survive reopening and remain distinct from tool arguments', async () => {
  for (const connection of ['openrouter-gemini', 'anthropic-haiku']) {
    const requests: Record<string, any>[] = []
    const catalog = models(source, { openrouter: 'fixture', anthropic: 'fixture' }, async (_, init) => {
      requests.push(JSON.parse(String(init!.body)))
      return Response.json(connection.startsWith('openrouter') ? {
        choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'observed' } }],
      } : { stop_reason: 'end_turn', content: [{ type: 'text', text: 'observed' }] })
    }, [connection])
    const definition = parseRoutine(`---\nname: main\ndescription: Media task\ninput: {type: object}\nmodel:\n  select: {operation: generation, input_modalities: [image]}\nport: {input: true, output: true, limits: {messages: 8, bytes: 8192, pending: 4}}\n---\nDescribe supplied media.\n`)
    const routine = composeRoutines([definition], catalog, [], [connection]).routines[0]!
    const bindings = [...catalog.bindings, routine.binding]
    const first = await setup(bindings)
    const id = await first.control.start('main', image, routine.permissions, limits)
    const additional = connection.startsWith('openrouter') ? audio : image
    await first.control.send(id, { id: 'media-1', content: additional })
    const journal = await Array.fromAsync(first.store.read())
    await first.control.close()
    const restored = await setup(bindings, new MemoryStore(journal))
    try {
      assert.equal(await restored.control.send(id, { id: 'media-1', content: additional }), 1)
      assert.deepEqual(await restored.control.run(id), { status: 'completed', content: 'observed' })
      assert.equal(requests.length, 1)
      const user = requests[0]!.messages.filter((m: { role: string }) => m.role === 'user')
      const compile = connection.startsWith('openrouter') ? openrouter : anthropic
      assert.deepEqual(user.map((m: { content: Json }) => m.content), [compile(image, ['text', 'image']), compile(additional, ['text', 'image', 'audio'])])
      assert.equal(restored.control.view(id).ports[id]!.pending.length, 0)
      assert.deepEqual((await restored.control.value(restored.control.view(id).input!)), image)
      const requestCommit = restored.history.commits.find(c => c.events.some(e => (e as { consumeMessages?: string[] }).consumeMessages?.includes('media-1')))!
      assert.ok(requestCommit.events.some(e => (e as { calls?: unknown[] }).calls?.length === 1))
    } finally { await restored.control.close() }
  }
})

test('unsupported native modality fails before inference and catalog selection honors audio and video needs', async () => {
  let requests = 0
  const catalog = models(source, { openrouter: 'fixture' }, async () => {
    requests++
    throw new Error('Must not dispatch')
  })
  const selected = catalog.resolve({ select: { operation: 'generation', input_modalities: ['audio', 'video'] } },
    { operation: 'generation', tools: false, structured_output: false })
  assert.equal(selected.descriptor.connection, 'openrouter-gemini')
  const definition = parseRoutine(`---\nname: main\ndescription: Unsupported audio\ninput: {type: object}\nmodel: {provider: openrouter, id: anthropic/claude-haiku-4.5}\n---\nTranscribe input.\n`)
  const routine = composeRoutines([definition], catalog, [], catalog.bindings.map(b => b.id)).routines[0]!
  const { control } = await setup([...catalog.bindings, routine.binding])
  try {
    const id = await control.start('main', audio, routine.permissions, limits)
    assert.equal((await control.run(id)).status, 'failed')
    assert.equal(requests, 0)
    assert.equal(control.view(id).calls.length, 0)
  } finally { await control.close() }
})
