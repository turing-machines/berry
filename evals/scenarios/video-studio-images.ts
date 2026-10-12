import {modelDefaults} from '../../composition/model-defaults.ts'
import assert from 'node:assert/strict'
import {readFile, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {scenario} from '../scenario.ts'
import {trajectoryGrader} from '../graders/trajectory.ts'
import {buildAssembly, assemblyConfiguration, openAssembly} from '../../composition/assembly.ts'
import {HostComponents} from '../../composition/components.ts'
import {FileStore} from '../../adapters/stores/file.ts'
import {buildComposition} from '../../native/build.ts'
import {fileBytes, readFile as fileManifest} from '../../machine/files.ts'
import {videoStudioConnections} from '../../scripts/video-studio-package.ts'
import type {Json} from '../../machine/memory/value.ts'

const cases = [
  {brief: 'Финальный ключевой кадр. Важнее всего точное соблюдение сложной композиции и аккуратная детализация. Скорость не важна.', expected: 'sunburst_final'},
  {brief: 'Нужен быстрый грубый превью-кадр для раскадровки. Приоритет — скорость итераций, это не финальная картинка.', expected: 'flare_draft'},
  {brief: 'Самый экономный черновик для массового перебора идей. Низкого разрешения достаточно, финальное качество не требуется.', expected: 'flare_draft'},
  {brief: 'Финальное рекламное изображение товара в новом окружении с правдоподобными материалами и освещением. Экономичность важна.', expected: 'sunburst_final'},
]

export default scenario({id: 'video-studio-images', version: '3', boundary: 'contract', modelMode: 'live',
  timeoutMs: 600000, evidenceBytes: 67108864,
  description: 'Isolated authored image routing: four fixed semantic choices, one generated frame and one reference-conditioned image, with retained source bytes and no film generation.',
  async run(context) {
    if (!process.env.OPENROUTER_API_KEY) throw Error('This live witness requires an explicit OpenRouter credential')
    const connections = Object.fromEntries(Object.entries(videoStudioConnections).filter(([name]) => name.startsWith('image.')))
    const permissions = [modelDefaults.classification, ...Object.values(connections)]
    const assembly = join(context.workspace, 'assembly.yaml')
    await writeFile(assembly, JSON.stringify({entry: null, packages: {"berry/openrouter": {version: "2"}}, capabilities: [], permissions,
      limits: {calls: 64, steps: 192, concurrency: 2, timeout: 600000}}))
    const bytes = await buildAssembly(assembly), state = join(context.directory, 'machine.sqlite')
    let requests = 0
    const transport: Json[] = []
    const send: typeof fetch = async (url, options) => {
      requests++
      const response = await fetch(url, options)
      transport.push({url: String(url), status: response.status,
        ...(!response.ok ? {error: (await response.clone().text()).slice(0, 2000)} : {})})
      return response
    }
    const open = async () => {
      const host = await new HostComponents({workspace: context.workspace, state, environment: {}, credentialEnvironment: {}}, undefined, assemblyConfiguration(bytes), undefined, undefined, undefined, context.log).open()
      try {return {host, ...await openAssembly(new FileStore(state), bytes, host, {openrouter: process.env.OPENROUTER_API_KEY!}, send, host.code, new Map(), undefined, '2', context.log)}}
      catch (error) {await host.close(); throw error}
    }
    let owner = await open()
    context.defer('isolated image machine', async () => {await owner.host.close(); await owner.machine.close()})
    const observations: {brief: string; expected: string; observed: Json; id: string}[] = []
    const generated: {id: string; outcome: Json}[] = []
    context.collect('original routing evidence', async () => {
      await context.evidence.save('history.bundle', await owner.machine.export(), 'application/json')
      await context.evidence.json('observations', {observations, generated, requests})
      await context.evidence.json('usage', await owner.assembly.usage.read())
      await context.evidence.json('transport', transport)
    })
    const sources = await Promise.all(['prepare_image.md', 'choose_image.md', 'generate_image.md', 'image-profiles.mjs'].map(async path =>
      ({path, content: await readFile(new URL('../../bundles/video-studio/' + path, import.meta.url), 'utf8')})))
    const bundle = buildComposition(sources, 'prepare_image', ['generate_image'], Object.keys(connections))
    await context.evidence.save('agent.bundle', bundle, 'application/json')
    const root = await owner.machine.prepare(bundle, permissions, connections)
    const invoke = async (entry: string, input: Json) => {
      const id = await owner.machine.invoke(root, entry, input, {calls: 16, steps: 48, concurrency: 2, deadline: context.deadline})
      const outcome = await owner.machine.run(id, context.signal)
      assert.equal(outcome.status, 'completed', JSON.stringify(outcome))
      return {id, outcome}
    }
    for (const item of cases) {
      const result = await invoke('prepare_image', {prompt: 'A ceramic vessel on a table beside a window.', context: {brief: item.brief, role: 'frame'}})
      observations.push({...item, observed: (result.outcome.content as any).profile, id: result.id})
    }
    // Grade semantic selection before spending on image generation.
    assert.ok(observations.every(item => item.observed === item.expected), JSON.stringify(observations))
    if (context.input.selectionOnly === true) {
      await context.evidence.json('result', {choices: observations.length, matched: observations.filter(row => row.observed === row.expected).length,
        images: 0, selectionOnly: true})
      return
    }
    let reference: Json | undefined
    for (let index = 0; index < 2; index++) {
      const prompt = index === 0
        ? 'Cinematic wide shot, a sculptural ivory paper spiral suspended in a deserted train station at sunset. Dust in the air, realistic materials, restrained composition, no people, no letters.'
        : 'Preserve the exact ivory paper spiral from the reference, its folded silhouette and material. Show it in a closer cinematic view beside the same station window at sunset. No people or text.'
      const selected = await invoke('prepare_image', {prompt, ...(reference ? {reference} : {}), context: {
        brief: index === 0 ? 'Финальный кадр. Используй Flare.' : 'Финальный точный кадр по референсу. Используй Sunburst.',
        role: index === 0 ? 'reference' : 'frame'}})
      const result = await invoke('generate_image', selected.outcome.content)
      generated.push({id: result.id, outcome: result.outcome as unknown as Json})
      const output = result.outcome.content as any
      reference = output.file
      const file = fileManifest(await owner.machine.value(output.file.$ref))
      assert.ok(file.mediaType.startsWith('image/') && file.bytes > 1000)
      await context.evidence.save(`image-${index}.${file.mediaType === 'image/jpeg' ? 'jpg' : file.mediaType.split('/')[1]}`,
        fileBytes({get: owner.machine.value.bind(owner.machine)}, file), file.mediaType)
    }
    const before = requests
    await owner.host.close(); await owner.machine.close(); owner = await open()
    assert.deepEqual(await owner.machine.run(generated.at(-1)!.id), generated.at(-1)!.outcome)
    assert.equal(requests, before)
    await context.evidence.json('result', {choices: observations.length, matched: observations.filter(row => row.observed === row.expected).length,
      images: generated.length, inertReopen: true})
  },
  graders: [trajectoryGrader('history.bundle'), {id: 'image-routing', version: '1', required: true,
    async assess(evidence) {
      const result = await evidence.json<{choices: number; matched: number; images: number; inertReopen?: boolean; selectionOnly?: boolean}>('result')
      return {status: result.choices === 4 && result.matched === 4 && (result.selectionOnly ? result.images === 0 : result.images === 2 && result.inertReopen) ? 'pass' : 'fail',
        explanation: result.selectionOnly ? 'Four real semantic selections through the shipped Video Studio chain. No media operation was dispatched; media generation is not qualified.'
          : 'Four fixed routing cases and two real image operations passed. Retained bytes and inert reopen qualify the path; they do not establish benchmark superiority or artistic/reference fidelity.',
        evidence: ['result', 'observations', 'history.bundle', 'usage']}
    }}],
})
