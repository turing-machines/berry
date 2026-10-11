import {createHash} from 'node:crypto'
import {createReadStream, readFileSync} from 'node:fs'
import {Component, type ComponentContext} from '../../machine/component.ts'
import {computerResource} from '../computer/contract.ts'
import type {ComponentRecord} from '../../machine/components.ts'
import type {ComponentHost} from '../host.ts'
import type {ComponentContribution} from '../contracts.ts'
import {processExecutor} from '../../machine/computer.ts'
import type {Binding} from '../../machine/control/step.ts'
import type {Tool} from '../../machine/control/tool.ts'
import {validateValue, type Schema} from '../../machine/control/tool-definition.ts'
import {address} from '../../machine/memory/value.ts'
import {fileBytes, readFile, retainFile} from '../../machine/files.ts'
import {render, sample, type Edit} from './render.mjs'

const implementation = address(['component.ts', 'render.mjs'].map(path => readFileSync(new URL(path, import.meta.url), 'utf8')))
const object = (properties: Record<string, Schema>, required = Object.keys(properties)): Schema => ({type: 'object', properties, required, additionalProperties: false})
const ref = object({$ref: {type: 'string'}})
const hashFile = async (path: string) => {const hash = createHash('sha256'); for await (const chunk of createReadStream(path)) hash.update(chunk); return hash.digest('hex')}
type Configuration = {ffmpeg: string; ffprobe: string; processTimeoutMs?: number; outputBytes?: number}

// Finite processing borrows Computer's ProcessResource and the host Workspace.
// Control schedules calls, Content retains outputs; there is no render service.
export class FFmpegComponent extends Component<ComponentContribution> {
  static readonly package = {id: 'ffmpeg', revision: '2', dependencies: ['computer'], capabilities: ['{id}.probe', '{id}.render', '{id}.sample'],
    configuration: object({ffmpeg: {type: 'string'}, ffprobe: {type: 'string'},
      processTimeoutMs: {type: 'integer', minimum: 1000, maximum: 3600000}, outputBytes: {type: 'integer', minimum: 1048576, maximum: 8589934592}}, ['ffmpeg', 'ffprobe']),
    presentation: {name: 'FFmpeg', description: 'Inspect retained media, sample visual frames and render finite edits through Computer in the local workspace. No cloud credentials.', publisher: 'Berry', version: '2', family: 'tools'}}
  readonly #host: ComponentHost
  readonly #computer: Component<ComponentContribution>
  readonly #configuration: Configuration
  readonly #lifetime = new AbortController()
  readonly #running = new Set<Promise<unknown>>()
  constructor(host: ComponentHost, record: ComponentRecord, dependencies: ReadonlyMap<string, Component<ComponentContribution>>) {
    const computer = dependencies.get('computer')
    if (!computer) throw new Error('FFmpeg requires the selected Computer contract')
    super(record.id, [computer])
    this.#host = host; this.#computer = computer
    validateValue(record.selection?.configuration, FFmpegComponent.package.configuration)
    this.#configuration = record.selection!.configuration as Configuration
  }
  async start(context: ComponentContext): Promise<ComponentContribution> {
    const workspace = this.#host.workspace
    const computer = processExecutor(computerResource(context, this.#computer))
    if (!computer) throw new Error('FFmpeg requires direct process execution from its Computer dependency')
    if (!workspace || !computer?.directory || this.#host.sandbox || ('sandboxed' in computer && computer.sandboxed)
      || await computer.directory('.') !== await workspace.directory('.')) throw new Error('This FFmpeg profile requires Computer in the host workspace scope')
    const {ffmpeg, ffprobe, processTimeoutMs = 240000, outputBytes = 1024 * 1024 * 1024} = this.#configuration
    const binaries = {ffmpeg: await hashFile(ffmpeg), probe: await hashFile(ffprobe)}
    const version = address({implementation, id: this.id, workspace: workspace.version, computer: computer.version, binaries, configuration: this.#configuration})
    return {bind: ({content}) => {
      if (!content.retain) throw new Error('FFmpeg requires incremental Content retention')
      const retain = content.retain.bind(content)
      const readAsset = async (file: {$ref: string}, path: string, call: Parameters<Tool['execute']>[1]) => {
        if (!call.memory) throw new Error('Media requires an admitted retained operand')
        const manifest = readFile(await call.memory.get(file.$ref))
        if (manifest.bytes > 256 * 1024 * 1024) throw new Error('This processing profile allows 256 MiB per input')
        await workspace.restoreFile(path, fileBytes(call.memory, manifest, 0, manifest.bytes, call.signal), manifest, call.signal)
        return manifest
      }
      const run = async (kind: 'ffmpeg' | 'probe', args: string[], cwd: string, call: Parameters<Tool['execute']>[1]) => {
        const command = kind === 'probe' ? ffprobe : ffmpeg
        if (await hashFile(command) !== binaries[kind]) throw new Error('Media executable changed since preparation')
        call.signal.throwIfAborted()
        const directory = await computer.directory!(cwd)
        const process = await computer.start({command, args, cwd: directory, timeout: processTimeoutMs, bytes: 512 * 1024,
          inheritEnvironment: ['PATH', 'HOME', 'LANG', 'FONTCONFIG_PATH']}, undefined, undefined, call.signal)
        const stop = () => {void process.stop().catch(() => {})}
        call.signal.addEventListener('abort', stop, {once: true})
        try {
          await process.ready; await process.done
          const observation = await process.read()
          call.signal.throwIfAborted()
          if (process.cleanupFailure || observation.exitCode !== 0 || observation.truncated || observation.timedOut)
            throw new Error('Media process failed: ' + JSON.stringify(observation))
          return observation.stdout
        } finally {call.signal.removeEventListener('abort', stop); await process.stop()}
      }
      const bind = (operation: string, description: string, input: Schema, execute: Tool['execute']): Binding => {
        const name = this.id + '.' + operation
        return {id: name, version, tool: {definition: {name, description, input, output: {type: 'object'}}, execute: (input, original) => {
          const call = {...original, signal: AbortSignal.any([original.signal, this.#lifetime.signal])}
          const pending = Promise.resolve().then(() => {call.signal.throwIfAborted(); return execute(input, call)})
          this.#running.add(pending)
          return pending.finally(() => this.#running.delete(pending))
        }}}
      }
      return {value: {bindings: [
        bind('sample', 'Extract up to 12 timestamped frames as a retained contact sheet from an explicit video or image. This observes sampled visuals, not audio or continuous motion.',
          object({file: ref, count: {type: 'integer', minimum: 1, maximum: 12}}, ['file']),
          (input, call) => sample({input: input as {file: {$ref: string}; count?: number}, call, workspace, readAsset, run,
            saveFile: (path, mediaType, filename, call) => retainFile(retain, workspace.stream(path, 1048576, call.signal), {mediaType, filename}, call.signal)})),
        bind('probe', 'Inspect the streams and duration of an explicit retained media file through FFprobe.', object({file: ref}), async (input, call) => {
          const directory = 'media/' + address(call.id).slice(7)
          await workspace.createDirectory(directory, call.signal)
          await readAsset((input as {file: {$ref: string}}).file, directory + '/source.media', call)
          return {isError: false, content: JSON.parse(await run('probe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', 'source.media'], directory, call))}
        }),
        bind('render', 'Render a supplied timeline, captions and soundtrack as 720p/24fps MP4. Retain original sources, an independently probed output and contact-sheet samples. No generation or creative selection.',
          object({title: {type: 'string'}, music: ref, musicMode: {type: 'string', enum: ['once', 'loop']},
            shots: {type: 'array', items: object({file: ref, seconds: {type: 'integer'}, caption: {type: 'string'}})}}, ['title', 'music', 'shots']),
          (input, call) => render({input: input as Edit, call, workspace, readAsset, run,
            saveFile: (path, mediaType, filename, call) => retainFile(retain, workspace.stream(path, outputBytes, call.signal), {mediaType, filename}, call.signal)})),
      ]}}
    }}
  }
  override async close(): Promise<void> {this.#lifetime.abort(); await Promise.allSettled(this.#running)}
}
