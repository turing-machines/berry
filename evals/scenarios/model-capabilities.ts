import {OpenRouterComponent} from '../../components/openrouter/component.ts'
import {AnthropicComponent} from '../../components/anthropic/component.ts'
import {crc32, deflateSync} from 'node:zlib'
import {stringify} from 'yaml'
import {scenario} from '../scenario.ts'
import {MachineDriver} from '../drivers/machine.ts'
import {trajectory} from '../graders/trajectory.ts'
import {describeModels} from '../../composition/models.ts'
import {buildComposition} from '../../native/build.ts'
import type {Execution} from '../../clients/shared/api.ts'

// Deterministic visual input: pixels, not a filename, carry the answer.
function greenImage(): string {
  const chunk = (name: string, bytes: Buffer) => {
    const data = Buffer.concat([Buffer.from(name), bytes]), size = Buffer.alloc(4), crc = Buffer.alloc(4)
    size.writeUInt32BE(bytes.length); crc.writeUInt32BE(crc32(data))
    return Buffer.concat([size, data, crc])
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(32, 0); header.writeUInt32BE(32, 4); header[8] = 8; header[9] = 2
  const row = Buffer.from([0, ...Array.from({length: 32}, () => [0, 200, 0]).flat()])
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.concat(Array.from({length: 32}, () => row)))), chunk('IEND', Buffer.alloc(0))]).toString('base64')
}

export default scenario({
  id: 'model-capabilities', version: '1', boundary: 'api', modelMode: 'live', timeoutMs: 1200000, evidenceBytes: 134217728,
  description: 'Configured generation connections receive an image, call a native routine and return its observed receipt through the ordinary machine.',
  async run(context) {
    const connections = context.input.connections
    if (!Array.isArray(connections) || !connections.length || connections.some(item => typeof item !== 'string')) throw new Error('Provide generation connection names')
    const catalog = describeModels([new OpenRouterComponent(), new AnthropicComponent()], connections)
    const driver = await MachineDriver.open(context, 'evals/fixtures/model-capabilities.yaml')
    const results: {connection: string; model: string; view: Execution}[] = []
    context.collect('capability-results', async () => { await context.evidence.json('results', {connections, results}) })
    for (const descriptor of catalog.models) {
      if (descriptor.operation !== 'generation') throw new Error('Expected generation')
      const output = {type: 'object', properties: {color: {type: 'string'}, receipt: {type: 'string'}}, required: ['color', 'receipt'], additionalProperties: false}
      const model = {select: {operation: 'generation', interaction: descriptor.interaction, input_modalities: ['image']}, max_output_tokens: 4096}
      const bundle = buildComposition([
        {path: 'observe.md', content: '---\n' + stringify({name: 'observe', description: 'Observe pixels and retain an observation.', model,
          tools: ['record_color'], output}) + '---\nIdentify the dominant color of the supplied image. Call record_color exactly once with the lowercase color. Return its complete result as your final answer. Do not invent a receipt.'},
        {path: 'record_color.md', content: '---\n' + stringify({name: 'record_color', description: 'Retain the observed color and obtain a receipt.', language: 'javascript',
          input: {type: 'string', enum: ['red', 'green', 'blue']}, output}) + '---\nexport default function(input) { return {color: input, receipt: "COLOR_RECORDED"} }'},
      ], 'observe')
      await context.evidence.save('subjects/' + descriptor.connection, bundle, 'application/json')
      const root = await driver.api.admit(bundle, context.signal)
      const prepared = await driver.api.prepare(root, [descriptor.connection], context.signal)
      const id = await driver.invoke(prepared.root, 'observe', {parts: [{text: 'Identify the dominant color in this image.'},
        {mediaType: 'image/png', raw: greenImage()}]}, descriptor.connection)
      const view = await driver.wait(id)
      results.push({connection: descriptor.connection, model: descriptor.id, view})
      await context.evidence.json('cases/' + descriptor.connection, view)
    }
  },
  graders: [trajectory, {id: 'image-tool-result', version: '1', required: true, async assess(evidence) {
    const {connections, results} = await evidence.json<{connections: string[]; results: {connection: string; model: string; view: Execution}[]}>('results')
    const passed = results.length === connections.length && new Set(results.map(item => item.connection)).size === connections.length
      && results.every(({view, model}) => view.outcome?.status === 'completed'
      && JSON.stringify(view.outcome.content) === JSON.stringify({color: 'green', receipt: 'COLOR_RECORDED'})
      && view.calls.filter(call => call.target?.definition.name === 'record_color' && call.outcome?.status === 'completed').length === 1
      && view.calls.filter(call => call.target?.definition.name === 'generate').every(call => {
        const outcome = call.outcome?.content as {metadata?: {model?: string}} | undefined
        return call.outcome?.status === 'completed' && outcome?.metadata?.model === model
      }))
    return {status: results.length && passed ? 'pass' : 'fail',
      explanation: 'Each selected connection must process the image, call the routine once and return its result under the recorded model. This is a narrow compatibility witness, not a coding or visual-quality benchmark.',
      evidence: ['results', 'history.bundle'], metrics: {connections: results.length}}
  }}],
})
