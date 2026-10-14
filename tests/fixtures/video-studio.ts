import assert from 'node:assert/strict'
import {mkdir, writeFile} from 'node:fs/promises'
import {join, resolve} from 'node:path'
import {createReadStream} from 'node:fs'
import {stringify} from 'yaml'
import {HostComponents} from '../../composition/components.ts'
import {distribution} from '../../composition/distribution.ts'
import {FFmpegComponent} from '../../components/ffmpeg/component.ts'
import {buildAssembly, openAssembly, assemblyConfiguration} from '../../composition/assembly.ts'
import {buildManifest, localBuildInput} from '../../composition/build.ts'
import {FileStore} from '../../adapters/stores/file.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {Agents} from '../../machine/agents.ts'
import {address} from '../../machine/memory/value.ts'
import {retainFile} from '../../machine/files.ts'
import {videoStudioConnections} from '../../scripts/video-studio-package.ts'
import type {ComponentSnapshot} from '../../machine/components.ts'
import type {SecretsSnapshot} from '../../machine/secrets.ts'

// Actual authored conversation, acquired media package and shared Services.
// Only text-model responses are controlled; no generation Tool is invoked.
export async function videoStudioFixture(directory: string, media: {film: string; clip: string; music?: string; image?: string}, origin: string) {
  const ffmpegPackage = distribution.selector(FFmpegComponent.package.id, FFmpegComponent.package.revision)
  assert.ok(ffmpegPackage, 'The installed FFmpeg implementation must be published in the distribution')
  const workspace = join(directory, 'workspace'), state = join(directory, 'machine.sqlite'), declaration = join(directory, 'assembly.yaml')
  await mkdir(workspace, {recursive: true})
  const grants = ["machine.catalog.read", "machine.instance.state.read", "machine.instance.state.write", "machine.context.read", 'files.read',
    ...Object.values(videoStudioConnections), 'openrouter-jev', 'openrouter-gpt-6-luna', 'openrouter-gpt-6-luna-stream']
  await writeFile(declaration, stringify({entry: null, capabilities: ["machine.instance.state.read", "machine.instance.state.write", "machine.context.read"],
    packages: {'berry/vault': {version: '1'}, 'berry/local-computer': {version: '3'}, 'berry/retained-files': {version: '2'}, 'berry/openrouter': {version: '2'},
      [ffmpegPackage.slice(0, ffmpegPackage.lastIndexOf('@'))]: {version: ffmpegPackage.slice(ffmpegPackage.lastIndexOf('@') + 1), dependencies: {computer: 'computer'}, config: {ffmpeg: process.execPath, ffprobe: process.execPath}}},
    permissions: [], models: {preference: ['openrouter-gpt-6-luna-stream', 'openrouter-gpt-6-luna']},
    limits: {calls: 160, steps: 640, concurrency: 4, timeout: 300000}}))
  const assembly = await buildAssembly(declaration), requests: any[] = []
  let restore: any
  const send: typeof fetch = async (_url, init) => {
    const request = JSON.parse(init!.body as string)
    assert.equal(request.stream, true, 'This witness never plans, reviews or generates paid media')
    requests.push(request)
    const tool = restore && requests.length === 1 ? {name: 'restore_project', arguments: '{}'}
      : requests.length === (restore ? 2 : 1) ? {name: 'open_review', arguments: '{}'} : null
    const response = {id: 'controlled-' + requests.length, object: 'chat.completion.chunk', created: 1, model: 'openai/gpt-6-luna',
      choices: [{index: 0, delta: tool ? {role: 'assistant', tool_calls: [{index: 0, id: 'review-' + requests.length, type: 'function', function: tool}]}
        : {role: 'assistant', content: 'The retained media are ready for review. No new media was generated.'}, finish_reason: tool ? 'tool_calls' : 'stop'}],
      usage: {prompt_tokens: 100, completion_tokens: 20}}
    return new Response('data: ' + JSON.stringify(response) + '\n\ndata: [DONE]\n\n', {headers: {'content-type': 'text/event-stream'}})
  }
  const open = async () => {
    const host = await new HostComponents({workspace, state, environment: {}, credentialEnvironment: {OPENROUTER_API_KEY: 'controlled-unused'}}, undefined, assemblyConfiguration(assembly)).open()
    try {return {host, ...await openAssembly(new FileStore(state), assembly, host, {}, send, host.code)}}
    catch (error) {await host.close(); throw error}
  }
  let owner = await open()
  const close = async () => {await owner.host.close(); await owner.machine.close()}
  const channel = (name: string) => owner.host.channels(owner.machine).find(channel => channel.name === name)!
  const signal = () => AbortSignal.timeout(30000)
  try {
    const account = await channel('account').read(signal()) as {server: {version: number}}
    await channel('account').send({action: 'select-server', origin, version: account.server.version}, signal())
    const secrets = await channel('secrets').read(signal()) as SecretsSnapshot, vault = secrets.stores.find(store => store.id === 'vault')!
    await channel('secrets').send({action: 'create', store: vault.id, identity: vault.identity, revision: vault.revision,
      name: 'unused-video-test', value: 'controlled-unused', uses: ['model:gemini-media'], hint: 'Unused isolated review credential'}, signal())
    await channel('components').send({id: 'gemini-media', version: 0, selection: {package: 'gemini-media', revision: '2', enabled: true, configuration: {secret: 'unused-video-test'}}}, signal())
    const snapshot = await channel('components').read(signal()) as ComponentSnapshot
    await channel('components').send({action: 'permissions', version: snapshot.permissions.selected.version, permissions: grants}, signal())
    await close(); owner = await open()
    const root = await owner.machine.prepare(await buildManifest(resolve('bundles/video-studio/package.yaml'), localBuildInput), grants, videoStudioConnections)
    await owner.machine.selectInstallation('video-studio', 0, root)
    const agents = new Agents(owner.machine, {limits: {calls: 160, steps: 640, concurrency: 4, timeout: 300000}}, new SystemClock())
    const listed = agents.list().find(agent => agent.name === 'video-studio')!
    assert.equal(listed.conversation, true); assert.equal(listed.available, true)
    const id = await agents.open(listed.id)
    const retain = async (path: string, mediaType: string, filename: string) => (await retainFile(value => owner.machine.retain(value), createReadStream(path), {mediaType, filename})).file
    const project = media.music && media.image ? {
      format: 'video-studio/2', brief: 'Retained abstract city', seconds: 6, visualMode: 'image_to_video', musicMode: 'once',
      plan: {title: 'Retained playback witness', character: 'An amber knot', style: 'Cyberpunk city', music: 'Instrumental',
        shots: [{seconds: 6, image: 'Abstract city', motion: 'Slow pan', caption: 'City'}]}, music: await retain(media.music, 'audio/mpeg', 'music.mp3'),
      character: await retain(media.image, 'image/jpeg', 'reference.jpg'), shots: [], edits: [], reviews: [],
      generations: [{result: {billingUnknown: true}}]
    } : {
      plan: {title: 'Retained playback witness'}, shots: [{file: await retain(media.clip, 'video/mp4', 'clip.mp4'), seconds: 6, caption: 'Original source'}],
      edits: [{file: await retain(media.clip, 'video/mp4', 'clip.mp4'), seconds: 6}, {file: await retain(media.film, 'video/mp4', 'film.mp4'), seconds: 36}],
      reviews: [{verdict: 'revise', observations: 'Original retained trial still requires a character-continuity correction.'}]
    }
    if (media.music && media.image) restore = project
    else await owner.machine.state!.set('instance:' + address(id).slice(7), 'project', 0, project)
    return {owner, channel, close, requests, id, root,
      request: restore ? JSON.stringify({operation: 'restore_project', source: 'Explicit retained local trial', project: restore}) : 'Show the retained film.'}
  } catch (error) {await close(); throw error}
}
