import {pathToFileURL} from 'node:url'
import {join} from 'node:path'
import type {AgentCapabilities, ContentBlock} from '@agentclientprotocol/sdk'
import {Workspace} from '../../adapters/workspace/workspace.ts'
import {fileBytes, readFile} from '../../machine/files.ts'
import type {ContentReader} from '../../machine/memory/retained.ts'
import {address, byteDigest, type Json} from '../../machine/memory/value.ts'
import {MediaType} from '../../utils/media-type.ts'
import {promptParts, sessionPrompt} from './session.ts'

export const attachmentBytes = 100 * 1048576
type FileInput = {name: string; mediaType: string; bytes: number; sha256: string; source: () => AsyncIterable<Uint8Array>}

// The call's explicit operands supply bytes; Workspace owns bounded, verified,
// absent-destination publication. No file inventory or new Content owner.
export async function prepareAttachments(content: Json, capabilities: AgentCapabilities, memory: ContentReader | undefined,
  signal: AbortSignal): Promise<readonly (ContentBlock | FileInput)[]> {
  const result: (ContentBlock | FileInput)[] = []
  let total = 0
  for (const part of promptParts(content)) {
    signal.throwIfAborted()
    if ('text' in part || 'data' in part || 'url' in part) {result.push(...sessionPrompt({parts: [part]}, capabilities)); continue}
    if ('file' in part) {
      if (!memory) throw new Error('The attached file is not available to this operation. Nothing was sent.')
      const file = readFile(await memory.get(part.file.$ref))
      if (file.bytes !== part.bytes || file.mediaType !== part.mediaType || part.filename !== undefined && file.filename !== part.filename)
        throw new Error('The attachment metadata does not match its retained file. Nothing was sent.')
      total += file.bytes
      result.push({name: file.filename, mediaType: file.mediaType, bytes: file.bytes, sha256: file.sha256,
        source: () => fileBytes(memory, file, 0, file.bytes, signal)})
    } else {
      const media = new MediaType(part.mediaType), bytes = Buffer.from(part.raw, 'base64')
      total += bytes.length
      if (media.type === 'image' && capabilities.promptCapabilities?.image
        || media.type === 'audio' && capabilities.promptCapabilities?.audio
        || media.textual && capabilities.promptCapabilities?.embeddedContext) {
        result.push(...sessionPrompt({parts: [part]}, capabilities))
      } else {
        const hash = byteDigest(); hash.update(bytes)
        result.push({name: part.filename ?? 'attachment', mediaType: part.mediaType, bytes: bytes.length, sha256: hash.finish(),
          source: async function* () {yield bytes}})
      }
    }
    if (total > attachmentBytes) throw new Error('Attachments can total up to 100 MiB per message. Nothing was sent.')
  }
  return result
}

export async function publishAttachments(parts: readonly (ContentBlock | FileInput)[], workspace: Workspace, call: string,
  host: Readonly<{platform: string; file(path: string, signal: AbortSignal): Promise<string>;
    importFile?(source: string, path: string, expected: Readonly<{bytes: number; sha256: string}>, signal: AbortSignal): Promise<string>}>,
  signal: AbortSignal, emit: (value: Json) => Promise<void>): Promise<ContentBlock[]> {
  const prompt: ContentBlock[] = [], directory = join('.berry-attachments', address(call).slice(7))
  for (const [index, part] of parts.entries()) {
    signal.throwIfAborted()
    if ('type' in part) {prompt.push(part); continue}
    // Original names remain display metadata. They cannot select a host path,
    // alternate data stream, executable basename or a Windows device name.
    const name = `${index}-` + part.name.replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, '_').slice(-160).replace(/[. ]+$/, '_')
    await workspace.createDirectory(directory, signal)
    const relative = join(directory, name)
    await workspace.restoreFile(relative, part.source(), part, signal)
    const staged = await host.file(await workspace.path(relative), signal)
    const path = host.importFile ? await host.importFile(staged, relative, part, signal) : staged
    const uri = pathToFileURL(path, {windows: host.platform === 'win32'}).href
    await emit({type: 'acp.attachment', name: part.name, mediaType: part.mediaType, bytes: part.bytes, sha256: part.sha256, uri})
    prompt.push({type: 'resource_link', uri, name: part.name, mimeType: part.mediaType, size: part.bytes},
      {type: 'text', text: `Attached file available to your native file tools: ${JSON.stringify({path, name: part.name, mediaType: part.mediaType, bytes: part.bytes})}. Read the file before describing its contents. This reference is not a document extraction or media observation.`})
  }
  return prompt
}
