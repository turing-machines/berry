import {modelDefaults} from '../composition/model-defaults.ts'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, writeFile, readFile as readText} from 'node:fs/promises'
import {resolve, join} from 'node:path'
import {createHash} from 'node:crypto'
import {spawn} from 'node:child_process'
import {stringify} from 'yaml'
import {HostComponents} from '../composition/components.ts'
import {distribution} from '../composition/distribution.ts'
import {FFmpegComponent} from '../components/ffmpeg/component.ts'
import {buildAssembly, openAssembly, assemblyConfiguration} from '../composition/assembly.ts'
import {FileStore} from '../adapters/stores/file.ts'
import {buildManifest, localBuildInput} from '../composition/build.ts'
import {buildComposition} from '../native/build.ts'
import type {ComponentSnapshot} from '../machine/components.ts'
import type {SecretsSnapshot} from '../machine/secrets.ts'
import type {Json} from '../machine/memory/value.ts'
import {retainFile, fileBytes, readFile} from '../machine/files.ts'
import {createReadStream} from 'node:fs'
import {videoReviewPackage, videoStudioConnections} from './video-studio-package.ts'

const mode = process.argv[2]
if (!['render', 'live', 'collect'].includes(mode ?? '')) throw new Error('Usage: node scripts/video-studio-run.ts render|live|collect [brief]')
const live = mode === 'live'
const durationSeconds = process.env.VIDEO_DURATION_SECONDS === undefined ? undefined : Number(process.env.VIDEO_DURATION_SECONDS)
if (durationSeconds !== undefined && (!Number.isSafeInteger(durationSeconds) || durationSeconds < 1)) throw new Error('VIDEO_DURATION_SECONDS must be a positive integer')
if (mode === 'render' && durationSeconds === undefined) throw new Error('The synthetic render witness requires explicit VIDEO_DURATION_SECONDS')
const remote = live || mode === 'collect'
const budget = '20'
if (remote && !process.env.GEMINI_API_KEY || live && !process.env.OPENROUTER_API_KEY) throw new Error('Remote trial requires explicit provider credentials')
const base = resolve('artifacts')
await mkdir(base, {recursive: true})
const directory = await mkdtemp(join(base, 'video-studio-')), workspace = join(directory, 'workspace'), state = join(directory, 'state.sqlite')
await mkdir(workspace)
const ffmpeg = process.env.VIDEO_FFMPEG
const ffprobe = process.env.VIDEO_FFPROBE
const ffmpegPackage = distribution.selector(FFmpegComponent.package.id, FFmpegComponent.package.revision)
assert.ok(ffmpegPackage, 'The installed FFmpeg implementation must be published in the distribution')
if (mode !== 'collect' && (!ffmpeg || !ffprobe)) throw new Error('Set VIDEO_FFMPEG and VIDEO_FFPROBE to explicit executable paths')
const grants = mode === 'collect' ? ['gemini-media.collect'] : mode === 'render' ? ['ffmpeg.render'] : [
  "machine.instance.state.read", "machine.instance.state.write", "machine.context.read", "files.read", "files.read", "machine.service.inspect", "machine.service.replace",
  ...Object.values(videoStudioConnections), modelDefaults.classification, modelDefaults.generation.request, modelDefaults.generation.stream]
await writeFile(join(directory, 'assembly.yaml'), stringify({entry: null,
  capabilities: ["machine.instance.state.read", "machine.instance.state.write", "machine.context.read"], permissions: [],
  packages: {'berry/vault': {version: '1'}, 'berry/retained-files': {version: '2'},
    ...(mode === 'collect' ? {} : {'berry/local-computer': {version: '2'}, [ffmpegPackage.slice(0, ffmpegPackage.lastIndexOf('@'))]: {version: ffmpegPackage.slice(ffmpegPackage.lastIndexOf('@') + 1), dependencies: {computer: 'computer'}, config: {ffmpeg, ffprobe}}}),
    ...(live ? {'berry/openrouter': {version: '2'}} : {})}, models: {preference: live ? [modelDefaults.generation.request] : []},
  limits: {calls: 160, steps: 640, concurrency: 2, timeout: 3600000}}))
const declaration = await buildAssembly(join(directory, 'assembly.yaml'))
const open = async () => {
  const host = await new HostComponents({workspace, state, environment: {PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', LANG: 'C.UTF-8',
    ...(process.env.SystemRoot ? {SystemRoot: process.env.SystemRoot} : {})},
    ...(live ? {credentialEnvironment: {OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY!}} : {})}, undefined, assemblyConfiguration(declaration)).open()
  try {return {host, ...await openAssembly(new FileStore(state), declaration, host, {}, fetch, host.code, new Map(), undefined, budget)}}
  catch (error) {await host.close(); throw error}
}
let owner = await open()
const close = async () => {await owner.host.close(); await owner.machine.close()}
const reopen = async () => {await close(); owner = await open()}
const signal = () => AbortSignal.timeout(30000)
const channel = (name: string) => owner.host.channels(owner.machine).find(channel => channel.name === name)!
try {
  if (remote) {
    const secrets = await channel('secrets').read(signal()) as SecretsSnapshot, vault = secrets.stores.find(store => store.id === 'vault')!
    await channel('secrets').send({action: 'create', store: vault.id, identity: vault.identity, revision: vault.revision,
      name: 'video-trial', value: process.env.GEMINI_API_KEY!, uses: ['model:gemini-media'], hint: 'Isolated video trial'}, signal())
    await channel('components').send({id: 'gemini-media', version: 0, selection: {package: 'gemini-media', revision: '2',
      enabled: true, configuration: {secret: 'video-trial'}}}, signal())
  }
  if (live) {
    const bytes = await videoReviewPackage(), source = join(directory, 'review.bundle')
    await writeFile(source, bytes, {flag: 'wx'})
    const acquired = await channel('components').send({action: 'acquire', source, integrity: 'sha256:' + createHash('sha256').update(bytes).digest('hex')}, signal()) as {package: {id: string; revision: string}}
    await channel('components').send({id: 'video-review', version: 0, selection: {package: acquired.package.id, revision: acquired.package.revision,
      enabled: true, trusted: true}}, signal())
  }
  const snapshot = await channel('components').read(signal()) as ComponentSnapshot
  await channel('components').send({action: 'permissions', version: snapshot.permissions.selected.version, permissions: grants}, signal())
  await reopen()
  for (const grant of grants) assert.ok(owner.machine.targets.some(target => target.id === grant), 'Missing supplied target: ' + grant)
  const tools = await channel('components').read(signal())
  await writeFile(join(directory, 'components.json'), JSON.stringify(tools, null, 2))
  const agent = await buildManifest(resolve('bundles/video-studio/package.yaml'), localBuildInput)
  await writeFile(join(directory, 'agent.bundle'), agent)
  let prepared: string, entry: string, input: Json
  if (mode === 'collect') {
    if (!process.env.VIDEO_ORIGINAL_JOB) throw new Error('Collection requires an explicit original job record path')
    const original = JSON.parse(await readText(resolve(process.env.VIDEO_ORIGINAL_JOB), 'utf8'))
    input = {job: {$ref: await owner.machine.retain(original)}}
    const consumer = buildComposition([{path: 'collect.md', content: '---\nname: collect\ndescription: Observe one supplied original job without generation\nlanguage: javascript\ntools: [video.collect]\n---\nexport default (input, tools) => tools["video.collect"](input)'}], 'collect', [], ['video.collect'])
    prepared = await owner.machine.prepare(consumer, ['gemini-media.collect'], {'video.collect': 'gemini-media.collect'}); entry = 'collect'
  } else if (live) {
    prepared = await owner.machine.prepare(agent, grants, videoStudioConnections)
    entry = 'video_studio'
    input = {...(durationSeconds === undefined ? {} : {durationSeconds}), brief: process.argv[3] ?? 'Create an original cinematic miniature film about a small copper robot tending the last glowing seed in a deserted moon greenhouse. Begin with solitude, discover water, grow one luminous tree and finish with the robot watching a tiny new world. Handmade stop-motion materials, ink-blue shadows, warm amber light, restrained wonder. English titles. No dialogue or singing.'}
  } else {
    assert.ok(durationSeconds !== undefined)
    const run = (args: string[]) => new Promise<void>((resolve, reject) => {
      const child = spawn(ffmpeg!, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-n', ...args], {cwd: workspace, stdio: ['ignore', 'ignore', 'pipe']})
      let error = ''; child.stderr.on('data', bytes => {error += bytes})
      child.on('error', reject); child.on('exit', code => code === 0 ? resolve() : reject(new Error(error)))
    })
    await run(['-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=24', '-t', '6', '-c:v', 'libx264', '-threads', '2', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', 'source.mp4'])
    await run(['-f', 'lavfi', '-i', `sine=frequency=330:sample_rate=48000:duration=${durationSeconds + 2}`, '-c:a', 'pcm_s16le', 'sound.wav'])
    const retained = async (filename: string, mediaType: string) => (await retainFile(value => owner.machine.retain(value), createReadStream(join(workspace, filename)), {filename, mediaType})).file
    const file = await retained('source.mp4', 'video/mp4'), music = await retained('sound.wav', 'audio/wav')
    input = {title: 'FINITE EDIT WITNESS', music, shots: Array.from({length: Math.ceil(durationSeconds / 6)}, (_, index) => ({file, seconds: Math.min(6, durationSeconds - index * 6), caption: 'Source-ordered shot ' + (index + 1)}))}
    const consumer = buildComposition([{path: 'render.md', content: '---\nname: render\ndescription: Invoke the packaged finite renderer\nlanguage: javascript\ntools: [video.render]\n---\nexport default (input, tools) => tools["video.render"](input)'}], 'render', [], ['video.render'])
    prepared = await owner.machine.prepare(consumer, ['ffmpeg.render'], {'video.render': 'ffmpeg.render'}); entry = 'render'
  }
  const id = await owner.machine.invoke(prepared, entry, input, {calls: 160, steps: 640, concurrency: 2, deadline: Date.now() + 3600000}, 'video-trial-1')
  await writeFile(join(directory, 'invocation.json'), JSON.stringify({id, prepared, entry, input, budgetUSD: budget}, null, 2))
  console.log(JSON.stringify({directory, id, mode, phase: 'admitted'}))
  let observed = 0
  const unwatch = owner.machine.watch(() => {
    const calls = owner.machine.inspect(id).calls
    if (calls.length > observed) {observed = calls.length; console.log(JSON.stringify({phase: 'working', calls: observed, tool: calls.at(-1)?.target?.definition.name}))}
  })
  const outcome = await owner.machine.run(id)
  unwatch()
  const usage = await owner.assembly.usage.read()
  await writeFile(join(directory, 'result.json'), JSON.stringify({id, prepared, outcome, usage, view: owner.machine.inspect(id)}, null, 2))
  if (outcome.status !== 'completed') throw new Error('Video trial did not complete; inspect retained result at ' + directory)
  const result = outcome.content as {file?: {$ref: string}; assets?: {file: {$ref: string}}[]; contact?: {$ref: string}}
  const reference = result.file ?? result.assets?.[0]?.file
  assert.ok(reference)
  const file = readFile(await owner.machine.value(reference.$ref))
  const output = join(directory, mode === 'collect' ? 'clip.mp4' : 'film.mp4')
  const {open: openFile} = await import('node:fs/promises'), handle = await openFile(output, 'wx')
  try {for await (const chunk of fileBytes({get: ref => owner.machine.value(ref)}, file)) await handle.writeFile(chunk)} finally {await handle.close()}
  await reopen()
  assert.deepEqual(owner.machine.inspect(id).outcome, outcome)
  assert.deepEqual(await owner.machine.run(id), outcome, 'Observation after reopen must not start any new generation')
  const restoredUsage = await owner.assembly.usage.read() as Record<string, Json>
  for (const key of ['usd', 'completed', 'unknown', 'uncovered', 'pending', 'budget_usd'])
    assert.deepEqual(restoredUsage[key], (usage as Record<string, Json>)[key])
  console.log(JSON.stringify({directory, id, file: output, status: 'passed', usage}))
} finally {await close()}
