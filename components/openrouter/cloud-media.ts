import {GatewayClient, GatewayFailure, type CloudRefusal, type MediaProfile} from '@berry/cloud-client/gateway'
import type {FileReference} from '@berry/cloud-client/files'
import {MediaGenerationResource, type ModelAccess} from '../../machine/models/resource.ts'
import type {MediaGenerationDescriptor} from '../../machine/models/descriptor.ts'
import {mediaInput, mediaReferences, readMediaInput} from '../../machine/models/media.ts'
import type {ToolDefinition} from '../../machine/control/tool-definition.ts'
import type {Tool, ToolResult} from '../../machine/control/tool.ts'
import {byteDigest, immutable, type Json} from '../../machine/memory/value.ts'
import {fastStart} from '../../utils/mp4.ts'
import {fileBytes, fileLimits, readFile, retainFile} from '../../machine/files.ts'
import {hasKeys, isObject} from '../../utils/object.ts'
import {cloudSubmission, refusedSubmission} from '../../adapters/models/cloud-operation.ts'

type Call = Parameters<Tool['execute']>[1]
type Prepared = Readonly<{serviceRevision: string; prompt: string; settings: Readonly<Record<string, Json>>
  reference?: Json; references?: readonly Json[]; first_frame?: Json; last_frame?: Json}>

// Each reference file has a deterministic Cloud identity, so a recovered call
// submits the identical original request and never a second generation.
function fileId(operation: string, index: number): string {
  return cloudSubmission(operation + '/file/' + index, {serviceRevision: '', input: ''}).id
}

/** The component's media model, funded by the account's Cloud profile. Cloud
 * admits and prices exactly the settings it publishes. */
export function cloudMedia(base: MediaGenerationDescriptor, profile: MediaProfile, source: string, observedAt: string): MediaGenerationDescriptor {
  const settings = {type: 'object', properties: profile.settings.properties, additionalProperties: false} as MediaGenerationDescriptor['settings']
  return {...base, version: profile.revision, settings, defaults: profile.defaults, input: mediaInput(profile.operation, settings),
    pricing: null, funding: 'account-quota', source, observed_at: observedAt}
}

/** Image or video generation through Cloud, paid in account credits. Reference
 * images are uploaded as the operation's declared inputs; the generated file
 * is retained in this machine's Content. Recovery reads the original operation. */
export class CloudMedia extends MediaGenerationResource {
  readonly definition: ToolDefinition
  readonly #profile: MediaProfile
  readonly #client: GatewayClient
  readonly #retain: ((value: Json) => Promise<string>) | undefined
  constructor(descriptor: MediaGenerationDescriptor, profile: MediaProfile, client: GatewayClient,
    retain: ((value: Json) => Promise<string>) | undefined, access: ModelAccess) {
    super(descriptor, access)
    this.#profile = profile; this.#client = client; this.#retain = retain
    this.definition = {name: descriptor.connection, description: `Generate retained ${descriptor.output_modalities.join('/')} with ${descriptor.id}, paid in account credits. References must be admitted Content files. Recovery reads the original operation; it never repeats a submission.`,
      input: descriptor.input, output: {type: 'object'}}
  }
  override get unavailable() {
    return this.#retain ? undefined : 'Cloud media generation requires the existing Content owner'
  }
  prepare(input: Json, settings: Readonly<Record<string, Json>>): Json {
    if (this.unavailable) throw new Error(this.unavailable)
    return immutable({serviceRevision: this.#profile.revision, ...readMediaInput(this.descriptor, input, settings) as Record<string, Json>})
  }
  execute(args: unknown, call: Call): Promise<ToolResult> {return this.#run(args, call, false)}
  async recover(args: unknown, call: Call): Promise<ToolResult | undefined> {
    try {return await this.#run(args, call, true)} catch {return undefined}
  }

  async #run(args: unknown, call: Call, recovering: boolean): Promise<ToolResult> {
    const prepared = immutable(args) as Prepared
    if (!isObject(prepared) || !hasKeys(prepared, ['serviceRevision', 'prompt', 'settings'], ['reference', 'references', 'first_frame', 'last_frame'])
      || prepared.serviceRevision !== this.#profile.revision) throw new Error('Invalid retained Cloud media request')
    if (!call.memory || !this.#retain) throw new Error(this.unavailable ?? 'Media references require admitted file operands')
    const operation = call.attempt?.id ?? call.id, uploads = new Map<string, {file: ReturnType<typeof readFile>; cloud: FileReference}>()
    const reference = async (value: Json, index: number): Promise<FileReference> => {
      if (!isObject(value) || typeof value.$ref !== 'string') throw new Error('Reference requires an admitted file operand')
      const file = readFile(await call.memory!.get(value.$ref))
      const cloud = {id: fileId(operation, index), digest: file.sha256, bytes: file.bytes, mediaType: file.mediaType}
      uploads.set(cloud.id, {file, cloud})
      return cloud
    }
    const references = await Promise.all(mediaReferences(prepared as Record<string, Json>).map(reference))
    const first = prepared.first_frame === undefined ? undefined : await reference(prepared.first_frame, references.length)
    const last = prepared.last_frame === undefined ? undefined : await reference(prepared.last_frame, references.length + 1)
    const submission = cloudSubmission(operation, {serviceRevision: prepared.serviceRevision, input: JSON.stringify({prompt: prepared.prompt,
      settings: prepared.settings, ...(references.length ? {references} : {}), ...(first ? {first_frame: first} : {}), ...(last ? {last_frame: last} : {})})})
    let status: number | undefined, refusal: CloudRefusal | undefined
    const submit = async () => {
      try {await this.#client.submit(submission, call.signal); status = undefined; refusal = undefined} catch (error) {
        call.signal.throwIfAborted()
        if (error instanceof GatewayFailure) {status = error.status; refusal = error.refusal}
      }
    }
    // Recovery never creates an operation; it continues only one Cloud holds.
    if (!recovering) await submit()
    // Declared inputs complete before the reserved operation is dispatched.
    // Listing them also proves that Cloud holds the original operation.
    if (uploads.size) {
      for (const file of (await this.#client.files(submission.id, call.signal)).files) {
        const held = uploads.get(file.id)
        if (!held || file.direction !== 'input' || file.complete) continue
        for (let offset = file.receivedBytes; offset < file.bytes; offset += fileLimits.chunkBytes) {
          const chunk = Buffer.concat(await Array.fromAsync(fileBytes(call.memory, held.file, offset, Math.min(fileLimits.chunkBytes, file.bytes - offset), call.signal)))
          await this.#client.uploadFile(submission.id, held.cloud, offset, chunk, call.signal)
        }
      }
      await submit()
    }
    const replay = await this.#client.wait(submission, call.signal, 300_000)
    if (replay.state === 'pending') return {isError: true, content: {message: 'The original Cloud media operation is still running; it was not resubmitted'},
      retry: {kind: 'transient', mode: 'recover'}}
    const refused = refusedSubmission(refusal, replay.state)
    if (refused) return refused
    if (replay.state !== 'complete' || !replay.success) throw new Error(`Cloud media operation is ${replay.state}${status === undefined ? '' : ` after HTTP ${status}`}; no generated file was established`)
    const listed = (await this.#client.files(submission.id, call.signal)).files.find(file => file.direction === 'output' && file.complete)
    if (!listed) throw new Error('The completed Cloud media operation retained no output file')
    const output: FileReference = {id: listed.id, digest: listed.digest, bytes: listed.bytes, mediaType: listed.mediaType}
    const client = this.#client, signal = call.signal
    const source = async function* () {
      for (let offset = 0; offset < output.bytes; offset += fileLimits.chunkBytes) yield await client.downloadFile(submission.id, output, offset, signal)
    }
    const extension = output.mediaType === 'video/mp4' ? 'mp4' : output.mediaType === 'image/jpeg' ? 'jpg' : output.mediaType.split('/')[1]
    // Cloud's digest names its original bytes; a video is then kept ready to
    // play while it downloads, its streams unchanged.
    const downloaded = Buffer.concat(await Array.fromAsync(source())), digest = byteDigest()
    digest.update(downloaded)
    if (digest.finish() !== output.digest) throw new Error('Downloaded Cloud media differs from its original digest')
    const retained = output.mediaType === 'video/mp4' ? fastStart(downloaded) : downloaded
    const {file, manifest} = await retainFile(this.#retain, (async function* () {yield retained})(), {mediaType: output.mediaType,
      filename: (this.descriptor.operation === 'video-generation' ? 'clip.' : 'image.') + extension}, call.signal)
    return {isError: false, content: {file, bytes: manifest.bytes, mediaType: manifest.mediaType, sha256: manifest.sha256, model: this.#profile.model}}
  }
}
