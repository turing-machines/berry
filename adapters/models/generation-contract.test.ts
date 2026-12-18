import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Content} from '../../runtime/memory/content.ts'
import {Contract} from '../../runtime/linking/contract.ts'
import {InvalidCallInput} from '../../runtime/linking/invalid-call-input.ts'
import {Logger, type LogRecord} from '../../utils/log.ts'
import {readFileSync} from 'node:fs'
import {parseYaml} from '../../utils/yaml.ts'
import {orderEffortLevels} from '../../runtime/models/effort.ts'
import {ModelFunctions, toolResponseText} from './model-functions.ts'
import {readArguments, strictParameters} from './openai/parameters.ts'
import {readTokenUsage} from '../../runtime/models/usage.ts'
import {toolReceipt} from '../../tests/fixtures/openrouter-server.ts'
import {GenerationPrefix} from './generation-prefix.ts'
import {GenerationContract} from './generation-contract.ts'
import {AnthropicGeneration} from './anthropic/generation.ts'
import {create as gemini} from './gemini/provider.ts'
import {create as openrouter} from './openrouter/provider.ts'
import {Model, defaultOutputTokens} from './model.ts'

test('a supplied generator validates its defaults while leaving caller settings to the call', async t => {
  const anthropic = (configuration: Content, access: {identity: string; key: () => Promise<string>}, send: typeof fetch) => {
    const {id, ...selected} = configuration.value as Record<string, unknown>
    const executor = new AnthropicGeneration(selected as ConstructorParameters<typeof AnthropicGeneration>[0], access, send)
    return new Model('anthropic', String(selected.model), 'generation', executor.binding(String(id)))
  }
  for (const [name, create] of Object.entries({anthropic, gemini, openrouter})) await t.test(name, () => {
    const bind = (maxTokens: number, settings: object, temperature?: number) => create(new Content({
      id: 'generate', model: 'fixture', responseModel: 'fixture', inputModalities: ['text'],
      requestBytes: 8192, responseBytes: 8192, maxOutputTokens: 32, ...(name === 'openrouter' && {routing: {}, structuredOutput: true}),
      settings: {type: 'object', additionalProperties: false,
        properties: {temperature: {type: 'number', maximum: 0.5}, max_output_tokens: {type: 'integer'}}, ...settings},
      defaults: {max_output_tokens: maxTokens, ...(temperature !== undefined && {temperature})},
    }, 8192), {identity: 'fixture', async key() {throw new Error('Opening a binding must not read its credential')}}, fetch)
    assert.throws(() => bind(33, {required: ['temperature']}), InvalidCallInput)
    assert.throws(() => bind(32, {}, 0.75), InvalidCallInput)
    const binding = bind(32, {required: ['temperature'], minProperties: 2}).binding
    const validate = Contract.inputValidator(binding.input!)
    const call = {instructions: 'Answer', input: 'Hello', turns: [], notifications: [], tools: [], output: {}}
    assert.throws(() => validate({...call, config: {max_output_tokens: 16}}), InvalidCallInput)
    validate({...call, config: {max_output_tokens: 16, temperature: 0.5}})
  })
})

test('GenerationContract.refused surfaces sanitized schema diagnostics and logs InvalidCallInput', () => {
  const records: LogRecord[] = []
  const log = new Logger({sink: {write(r) {records.push(r)}}, level: 'warn', timestamp: () => '2026-12-05T00:00:00.000Z', monotonic: () => 0})
  const contract = new GenerationContract({
    model: 'google/gemini-4-neon', responseModel: 'google/gemini-4-neon', access: 'fixture',
    inputModalities: ['text'], maxOutputTokens: 65536, requestBytes: 8192, responseBytes: 8192,
    settings: {type: 'object', properties: {max_output_tokens: {}}, additionalProperties: false},
    defaults: {max_output_tokens: 4096},
  }, {effort: {enum: ['low', 'high']}}, 32768)
  let caught: unknown
  try {
    contract.request({instructions: 'Answer', input: 'Hello', turns: [], notifications: [], tools: [], output: {}, config: {effort: 'low'}})
  } catch (error) {caught = error}
  assert.ok(caught instanceof InvalidCallInput)
  const refused = GenerationContract.refused(caught, log)
  assert.equal(refused.status, 'failed')
  assert.match(refused.value.error, /Invalid call input: data\/config must NOT have additional properties \(allowed: "max_output_tokens"\)/)
  assert.equal(records.length, 1)
  assert.equal(records[0]!.name, 'generation.refused')
  assert.equal(records[0]!.attributes.reason, 'invalid_input')
  assert.equal(records[0]!.attributes.errorType, 'InvalidCallInput')
})

test('orderEffortLevels establishes canonical ascending order including ultra and preserves future provider levels', () => {
  assert.deepEqual(
    orderEffortLevels(['ultra', 'max', 'xhigh', 'high', 'medium', 'low', 'minimal', 'none', 'max']),
    ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
  )
  assert.deepEqual(
    orderEffortLevels(['extreme', 'ultra', 'low']),
    ['low', 'ultra', 'extreme'],
  )
})

test('catalog model effort enums follow canonical effort order without drift', () => {
  for (const file of ['./openrouter/models.yaml', './gemini/models.yaml']) {
    const catalog = parseYaml(readFileSync(new URL(file, import.meta.url), 'utf8'), 'Invalid model catalog') as {models: {key: string; settings?: {properties?: {effort?: {enum?: string[]}}}}[]}
    for (const model of catalog.models) {
      const levels = model.settings?.properties?.effort?.enum
      if (!levels) continue
      assert.deepEqual(levels, orderEffortLevels(levels), `${file} ${model.key} effort enum must follow canonical order`)
    }
  }
})

test('ModelFunctions compacts validator-only schema boilerplate while preserving semantic constraints', () => {
  const functions = new ModelFunctions([{
    id: 'sample_op',
    description: 'Run sample operation.',
    input: {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      title: 'SampleInput',
      type: 'object',
      additionalProperties: false,
      required: ['path', 'title'],
      properties: {
        title: {type: 'string'},
        tag: {const: {title: 'public', additionalProperties: false}},
        path: {type: 'string', minLength: 1, pattern: '^[^\\u0000]+$'},
        limit: {type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER},
      },
    },
    output: {type: 'object'},
  }])
  const calls = ['call_p0_1', 'bad+id'].map(id => ({id, binding: 'sample_op', input: {}}))
  const {wireCalls} = functions.portable({calls, content: ''}, 0)
  assert.deepEqual(wireCalls?.map(call => call.id), ['call_p0_0', 'call_p0_1'])
  const decl = functions.declarations.get('sample_op')!
  assert.deepEqual(decl.parameters, {
    type: 'object', additionalProperties: false,
    required: ['path', 'title'],
    properties: {
      title: {type: 'string'},
      tag: {const: {title: 'public', additionalProperties: false}},
      path: {type: 'string', minLength: 1},
      limit: {type: 'integer', minimum: 1},
    },
  })
})

test('signed generation prefixes bind every message, configuration and ordered tool declaration', () => {
  const baseTool = {id: 'base_op', description: 'Base', input: {type: 'object'}, output: {type: 'object'}}
  const extraTool = {id: 'extra_op', description: 'Extra', input: {type: 'object'}, output: {type: 'object'}}
  const editedBase = {id: 'base_op', description: 'Mutated', input: {type: 'object'}, output: {type: 'object'}}
  const input = {instructions: 'sys', input: 'hi', turns: [], tools: [baseTool], notifications: [], output: {type: 'string'}, config: {}}
  const functions = new ModelFunctions(input.tools)
  const messages = ['🌲', {text: '"quoted"', data: {'10': 10, '2': 2}}]
  const canonical = (count: number) => new Content({config: input.config, instructions: input.instructions,
    messages: messages.slice(0, count), output: input.output, tools: [...functions.declarations]}, 65536)
  const full = canonical(messages.length)
  const replay = new GenerationPrefix(input, functions, full.bytes, input.instructions)
  for (const [index, message] of messages.entries()) {
    const state = {binding: 'b1', prefix: canonical(index).ref, content: ['ok']}
    assert.deepEqual(replay.verify(state, 'b1', 'content'), ['ok'])
    replay.push(message)
    assert.throws(() => replay.verify(state, 'b1', 'content'), /Foreign or edited provider state/)
  }
  assert.equal(replay.finish().prefix, full.ref)
  const state = {binding: 'b1', prefix: full.ref, content: ['ok']}
  for (const tools of [[baseTool, extraTool], [editedBase], [extraTool, baseTool], []]) {
    const changed = new GenerationPrefix(input, new ModelFunctions(tools), 65536, input.instructions)
    changed.push(...messages)
    assert.throws(() => changed.verify(state, 'b1', 'content'), /Foreign or edited provider state/)
  }
  const short = new GenerationPrefix(input, functions, full.bytes - 1, input.instructions)
  assert.throws(() => {
    short.push(...messages)
    short.finish()
  }, error => {
    const {value} = GenerationContract.refused(error)
    assert.partialDeepStrictEqual(value, {error: 'request_bytes_exceeded', limitBytes: full.bytes - 1, fixedBytes: full.bytes})
    return true
  })
  assert.throws(() => new GenerationPrefix(input, functions, 64, input.instructions), error => {
    const {value} = GenerationContract.refused(error)
    assert.ok('fixedBytes' in value && value.fixedBytes! > 64)
    return true
  })
  const history = new GenerationPrefix(input, functions, full.bytes - 1, input.instructions)
  history.push(messages[0]!)
  assert.throws(() => history.push(messages[1]!), error => !('fixedBytes' in GenerationContract.refused(error).value))
  assert.notEqual(GenerationContract.refused(new RangeError()).value.error, 'request_bytes_exceeded')
})

test('defaultOutputTokens gives reasoning models 32K headroom while respecting model ceilings and smaller windows', () => {
  assert.equal(defaultOutputTokens(128000, 1050000), 32768)
  assert.equal(defaultOutputTokens(64000, 200000), 32768)
  assert.equal(defaultOutputTokens(16384, 128000), 16384)
  assert.equal(defaultOutputTokens(32768, 32768), 8192)
  assert.equal(defaultOutputTokens(65536), 32768)
})

test('toolResponseText projects command, listing, search and edit outcomes compactly while remaining lossless', () => {
  const execBoth = toolResponseText({id: 'c1', outcome: {status: 'completed', value: {
    exitCode: 1, signal: null, timedOut: false, truncated: false, stdout: 'out\nstderr\nfake', stderr: 'err line\n',
  }}})
  assert.ok(!execBoth.includes('"signal"') && !execBoth.includes('"timedOut"') && !execBoth.includes('"truncated"'))
  assert.deepEqual(toolReceipt(execBoth), {status: 'completed', value: {exitCode: 1, stdout: 'out\nstderr\nfake', stderr: 'err line\n'}})

  const execEmpty = toolResponseText({id: 'c2', outcome: {status: 'completed', value: {
    exitCode: 0, signal: null, timedOut: false, truncated: false, stdout: '', stderr: '',
  }}})
  assert.equal(execEmpty, '{"status":"completed","value":{"exitCode":0}}')
  assert.deepEqual(toolReceipt(execEmpty), {status: 'completed', value: {exitCode: 0, stdout: '', stderr: ''}})

  const listing = toolResponseText({id: 'c3', outcome: {status: 'completed', value: {
    path: 'src', next: null, entries: [{name: 'sub', type: 'directory'}, {name: 'index.ts', type: 'file'}],
  }}})
  assert.equal(listing, '{"status":"completed","value":{"path":"src"}}\nentries\nsub/\nindex.ts')
  assert.deepEqual(toolReceipt(listing), {status: 'completed', value: {path: 'src', entries: [{name: 'sub', type: 'directory'}, {name: 'index.ts', type: 'file'}]}})

  const search = toolResponseText({id: 'c4', outcome: {status: 'completed', value: {
    skipped: 0, next: null, matches: [{path: 'a.ts', line: 7, text: 'const x = "hi"'}],
  }}})
  assert.equal(search, '{"status":"completed","value":{}}\nmatches\na.ts:7:const x = "hi"')
  assert.deepEqual(toolReceipt(search), {status: 'completed', value: {matches: [{path: 'a.ts', line: 7, text: 'const x = "hi"'}]}})

  const edited = toolResponseText({id: 'c5', outcome: {status: 'completed', value: {
    files: [{path: 'a.ts', version: 'sha256:' + '0'.repeat(64), bytes: 12, hunks: [{old: 3, next: 3}]}],
  }}})
  assert.deepEqual(JSON.parse(edited).value.files, [{path: 'a.ts', version: 'sha256:' + '0'.repeat(64), bytes: 12, hunks: [{old: 3, next: 3}]}])

  const partial = toolResponseText({id: 'c6', outcome: {status: 'completed', partial: true, value: {call: 'c6', bytes: 99, preview: 'x', next: 1}}})
  assert.equal(JSON.parse(partial).partial, true)
})

test('ModelFunctions projects pure string tools to freeform custom tools only when customText is enabled', () => {
  const tools = [
    {id: 'files_edit', description: 'Apply patch.', input: {type: 'string', minLength: 1}, output: {type: 'object'}},
    {id: 'choose', description: 'Pick one.', input: {type: 'string', enum: ['a', 'b']}, output: {type: 'string'}},
    {id: 'read', description: 'Read file.', input: {type: 'object', additionalProperties: false, required: ['path'], properties: {path: {type: 'string'}}}, output: {type: 'object'}},
  ]
  const custom = new ModelFunctions(tools, {strictParameters, customText: true})
  assert.equal(custom.declarations.get('files_edit')!.custom, true)
  assert.equal(custom.declarations.get('files_edit')!.wrapped, false)
  assert.equal(custom.declarations.get('choose')!.custom, undefined)
  assert.equal(custom.declarations.get('choose')!.wrapped, true)
  assert.equal(custom.declarations.get('read')!.custom, undefined)
  assert.equal(custom.declarations.get('read')!.strict, true)

  const accepted = custom.customProposal('c1', 'files_edit', '*** Begin Patch\n*** End Patch', 1024)
  assert.deepEqual(accepted, {id: 'c1', binding: 'files_edit', input: '*** Begin Patch\n*** End Patch'})
  assert.ok('inputError' in custom.customProposal('c2', 'read', 'raw', 1024))
  assert.ok('inputError' in custom.proposal('c3', 'files_edit', () => ({input: 'raw'}), 1024))

  const portableCustom = custom.portable({content: '', calls: [accepted]}, 0)
  assert.deepEqual(portableCustom.wireCalls, [{id: 'call_p0_0', name: 'files_edit', custom: true, input: '*** Begin Patch\n*** End Patch'}])

  // Replaying the same call onto a standard function-only provider wraps it transparently in {input}.
  const standard = new ModelFunctions(tools, {strictParameters})
  assert.equal(standard.declarations.get('files_edit')!.custom, undefined)
  assert.equal(standard.declarations.get('files_edit')!.wrapped, true)
  const portableStandard = standard.portable({content: '', calls: [accepted]}, 0)
  assert.deepEqual(portableStandard.wireCalls, [{id: 'call_p0_0', name: 'files_edit', arguments: {input: '*** Begin Patch\n*** End Patch'}}])

  // Deferred tool validation fails closed regardless of whether deferTools is enabled.
  assert.throws(() => new ModelFunctions(tools, {deferredTools: ['missing']}), /Unknown deferred tool/)
  assert.throws(() => new ModelFunctions(tools, {deferredTools: ['read', 'read']}), /Duplicate deferred tool/)
  const deferred = new ModelFunctions(tools, {deferredTools: ['read'], deferTools: true})
  assert.equal(deferred.hasDeferred, true)
  assert.equal(deferred.declarations.get('read')!.deferred, true)
  assert.equal(deferred.declarations.get('choose')!.deferred, undefined)
})

test('strictParameters projects required and optional enum/const fields and readTokenUsage bounds extended counters', () => {
  const projected = strictParameters({
    type: 'object', additionalProperties: false, required: ['mode'],
    properties: {mode: {enum: ['path', 'content']}, order: {enum: ['asc', 'desc']}, until: {const: 'exit'}},
  })
  assert.ok(projected)
  const props = projected.properties as Record<string, unknown>
  assert.deepEqual(projected.required, ['mode', 'order', 'until'])
  assert.deepEqual(props.mode, {type: 'string', enum: ['path', 'content']})
  assert.deepEqual(props.order, {type: ['string', 'null'], enum: ['asc', 'desc', null]})
  assert.deepEqual(props.until, {type: ['string', 'null'], enum: ['exit', null]})
  assert.deepEqual(readArguments('{"mode":"content","order":null,"until":"exit"}', projected), {mode: 'content', until: 'exit'})

  assert.deepEqual(readTokenUsage({inputTokens: 100, totalTokens: 140, cachedTokens: 80, cacheWriteTokens: 10, reasoningTokens: 25}),
    {inputTokens: 100, totalTokens: 140, cachedTokens: 80, cacheWriteTokens: 10, reasoningTokens: 25})
  assert.deepEqual(readTokenUsage({inputTokens: 100, totalTokens: 140, reasoningTokens: 999, cacheWriteTokens: -1}),
    {inputTokens: 100, totalTokens: 140})
})
