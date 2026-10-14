import assert from 'node:assert/strict'
import {mkdir, readFile, writeFile} from 'node:fs/promises'
import {createReadStream} from 'node:fs'
import {join} from 'node:path'
import {compose} from '../../composition/compose.ts'
import {composeRoutines} from '../../composition/native.ts'
import {instanceTools} from '../../composition/instance.ts'
import {ComponentAccess} from '../../composition/component-access.ts'
import {parseRoutine} from '../../native/parse.ts'
import {Workspace} from '../../adapters/workspace/workspace.ts'
import {retainedFileTools} from '../../adapters/workspace/retained-files.ts'
import {evaluator} from '../../adapters/code/evaluate.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {ModelCatalog} from '../../machine/models/catalog.ts'
import {retainFile, fileBytes, readFile as manifest} from '../../machine/files.ts'
import {LocalComputerComponent} from '../../components/computer/component.ts'
import {computerResource} from '../../components/computer/contract.ts'
import {processExecutor, type ProcessHandle, type ProcessObservation} from '../../machine/computer.ts'
import {FFmpegComponent} from '../../components/ffmpeg/component.ts'
import {ComponentScope} from '../../machine/component.ts'
import type {Binding} from '../../machine/control/step.ts'

// Real native decoding/encoding and authored worker; only generation and artistic
// judgement are controlled. No keys, external requests or user state are used.
export async function videoStudioProcessing(directory: string, ffmpeg: string, ffprobe: string) {
  await mkdir(directory, {recursive: true})
  const workspace = new Workspace(directory), clock = new SystemClock()
  const environment = Object.fromEntries(['PATH', 'SystemRoot', 'TEMP', 'TMP'].flatMap(name => process.env[name] ? [[name, process.env[name]!]] : []))
  const host = {workspace, clock, environment, state: join(directory, 'computer-state')}
  const computer = new LocalComputerComponent(host, {id: 'computer', version: 1,
    selection: {package: LocalComputerComponent.package, enabled: true, dependencies: {}, configuration: {}}})
  const processing = new FFmpegComponent(host, {id: 'video', version: 1,
    selection: {package: FFmpegComponent.package, enabled: true, dependencies: {computer: 'computer'}, configuration: {ffmpeg, ffprobe}}}, new Map([['computer', computer]]))
  const scope = new ComponentScope([processing])
  await scope.open()
  const contribution = scope.get(processing)
  const executor = processExecutor(computerResource(scope, computer))
  assert.ok(executor)
  const commands = async (args: string[]) => {
    const child = await executor.start({command: ffmpeg, args: ['-hide_banner', '-loglevel', 'error', '-nostdin', '-n', ...args],
      cwd: directory, timeout: 90000, bytes: 65536, inheritEnvironment: []})
    await child.done
    const observation = await child.read()
    assert.equal(observation.exitCode, 0, JSON.stringify(observation))
    assert.equal(child.cleanupFailure, undefined)
  }
  let music!: {$ref: string}, clip!: {$ref: string}
  const calls: string[] = []
  const machine = await compose(join(directory, 'processing.sqlite'), async machine => {
    const tool = (id: string, execute: (input: any) => any): Binding => ({id, version: 'controlled',
      tool: {definition: {name: id, description: 'Controlled paid boundary'}, execute: async input => {calls.push(id); return {isError: false, content: await execute(input)}}}})
    const bound = await contribution.bind!(new ComponentAccess(machine, clock, 'video'))
    const bindings = [...bound.value.bindings, ...instanceTools(machine), ...retainedFileTools('files', workspace, machine.retain.bind(machine)),
      tool('higgsfield_clip', () => {throw Error('Unexpected provider change')}),
      tool('higgsfield_preflight', () => {throw Error('Unexpected provider preflight')}),
      tool('video.music', () => ({assets: [{file: music}]})), tool('video.clip', () => ({assets: [{file: clip}]})),
      tool('prepare_image', () => {throw Error('Unexpected image selection')}), tool('generate_image', () => {throw Error('Unexpected image generation')}), tool('video.collect', () => {throw Error('Unexpected collection')}),
      tool('design_film', input => {
        const data = JSON.parse(input.parts[0].text), bytes = Buffer.from(input.parts[1].raw, 'base64')
        assert.equal(bytes.readUInt16BE(0), 0xffd8, 'Planner must receive actual JPEG bytes')
        assert.equal(data.durationSeconds, 60); assert.equal(data.references.length, 1)
        assert.equal(data.references[0].samples.length, 12)
        assert.equal(data.references[0].file.$ref, clip.$ref)
        return {title: 'Native processing witness', style: 'Controlled test pattern', character: 'Geometric motif', music: 'Controlled tone',
          referenceObservations: 'Sampled geometric shapes; audio and motion unassessed',
          shots: Array.from({length: 10}, (_, index) => ({seconds: 6, image: 'Geometric scene', motion: 'Pattern motion', caption: 'Scene ' + (index + 1)}))}
      }),
      tool('review_film', input => {assert.equal(Buffer.from(input.parts[1].raw, 'base64').readUInt16BE(0), 0xffd8)
        return {verdict: 'accept', replace: -1, observations: 'Controlled review only', instruction: ''}})]
    const sources = await Promise.all(['main', 'plan', 'inspect_edit'].map(name => readFile(new URL('../../bundles/video-studio/' + name + '.md', import.meta.url), 'utf8')))
    const routines = composeRoutines(sources.map(parseRoutine), new ModelCatalog([]), bindings,
      [...bindings.map(b => b.id), 'video_studio', 'plan_film', 'inspect_edit'], new Map(), false, new Map(), evaluator).routines
    return [...bindings, ...routines.map(r => r.binding)]
  }, 2)
  try {
    // Tree termination must retain host authority even when a child receives no
    // SystemRoot, or supplies its own unrelated value.
    if (process.platform === 'win32') for (const root of [undefined, 'C:\\not-a-host-root']) {
      const child: ProcessHandle = await executor.start({command: root ? join(environment.SystemRoot!, 'System32', 'cmd.exe') : process.execPath,
        args: root ? ['/d', '/c', 'echo %SystemRoot%&set /p hold='] : ['-e', 'process.stdout.write(JSON.stringify({root:process.env.SystemRoot??null}));process.stdin.resume()'],
        cwd: directory, timeout: 15000, bytes: 4096, inheritEnvironment: []}, root ? [{name: 'SystemRoot', value: root}] : [])
      try {
        await child.ready
        const output: ProcessObservation = await child.observe(0, 5000, AbortSignal.timeout(10000))
        if (root) assert.equal(output.stdout.trim(), root)
        else assert.deepEqual(JSON.parse(output.stdout), {root: environment.SystemRoot})
      } finally {await child.stop(); await child.done}
      assert.equal(child.cleanupFailure, undefined)
    }
    await commands(['-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=24', '-t', '8', '-c:v', 'libx264', '-threads', '2', '-preset', 'ultrafast', 'source.mp4'])
    await commands(['-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=48000:duration=62', '-c:a', 'pcm_s16le', 'sound.wav'])
    const retain = async (name: string, mediaType: string) => (await retainFile(machine.retain.bind(machine), createReadStream(join(directory, name)), {filename: name, mediaType})).file
    music = await retain('sound.wav', 'audio/wav'); clip = await retain('source.mp4', 'video/mp4')
    const id = await machine.start('video_studio', {brief: 'Make a one-minute film using the attached visual reference', durationSeconds: 60,
      visualMode: 'text_to_video', references: [clip]}, machine.targets.map(t => t.id), {calls: 256, steps: 768, concurrency: 2, deadline: Date.now() + 360000})
    const outcome = await machine.run(id)
    await writeFile(join(directory, 'outcome.json'), JSON.stringify(outcome))
    assert.equal(outcome.status, 'completed', JSON.stringify(outcome))
    const result = outcome.content as any
    assert.equal(result.seconds, 60); assert.equal(result.project.shots.length, 10)
    assert.equal(result.project.character, null)
    assert.equal(result.project.plan.references[0].samples.length, 12)
    assert.equal(calls.filter(name => name === 'video.music').length, 1)
    assert.equal(calls.filter(name => name === 'video.clip').length, 10)
    assert.equal(calls.filter(name => name === 'design_film').length, 1)
    const count = calls.length
    assert.deepEqual(await machine.run(id), outcome)
    assert.equal(calls.length, count, 'Re-observation cannot regenerate media')
    const file = manifest(await machine.value(result.file.$ref))
    const bytes = Buffer.concat(await Array.fromAsync(fileBytes({get: machine.value.bind(machine)}, file)))
    await writeFile(join(directory, 'film.mp4'), bytes)
    await writeFile(join(directory, 'history.bundle'), await machine.export())
    return {seconds: result.seconds, shots: result.project.shots.length, samples: result.project.plan.references[0].samples.length,
      bytes: file.bytes, musicCalls: 1, clipCalls: 10, reobservationCalls: calls.length - count, platform: process.platform, cleanup: true}
  } finally {await machine.close(); await scope.close(); await workspace.close()}
}
