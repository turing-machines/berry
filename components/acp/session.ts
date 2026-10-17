import type {AgentCapabilities, ContentBlock, SessionConfigOption, SessionModeState} from '@agentclientprotocol/sdk'
import {address, type Json} from '../../machine/memory/value.ts'
import {readContent, type Part} from '../../machine/ports/content.ts'
import {provenanceEvidence} from '../../machine/context/evidence.ts'
import {modelPart, portMessage} from '../../adapters/models/format.ts'
import {validateMessage, type Message} from '../../machine/ports/port.ts'
import {readConversationSettings, type ConversationSettings, type ConversationSetting} from '../../machine/ports/settings.ts'
import {hasKeys, isObject} from '../../utils/object.ts'
import {decodeUtf8} from '../../utils/utf8.ts'
import {MediaType} from '../../utils/media-type.ts'
import type {ToolDefinition} from '../../machine/control/tool-definition.ts'
import {isReference, type Reference} from '../../machine/memory/memory.ts'

export type ACPSessionConfiguration = readonly Readonly<{id: string; value: string | boolean; declaration: string}>[]
export type ACPSessionOperation = (Readonly<{operation: 'inspect'; session?: string}>
  | Readonly<{operation: 'open'; native: Reference; session?: never}>
  | Readonly<{operation: 'configure'; session: string; revision: string; id: string; value: string | boolean; configuration?: ACPSessionConfiguration}>
  | Readonly<{operation: 'prompt'; session?: string; content: Json; from?: Omit<Message, 'content'>; configuration?: ACPSessionConfiguration}>) & Readonly<{tools?:readonly ToolDefinition[]}>
export type ACPSessionMetadata = {configOptions?: SessionConfigOption[] | null; modes?: SessionModeState | null}
export const acpSessionInputBytes = 6 * 1048576

export function readACPSessionOperation(value: unknown): ACPSessionOperation {
  if (!isObject(value) || value.session !== undefined && (typeof value.session !== 'string' || !/^[a-zA-Z0-9_.:/-]{1,256}$/.test(value.session)))
    throw new Error('ACP requires an exact ACP session ID')
  if (value.configuration !== undefined && (!Array.isArray(value.configuration) || value.configuration.length > 32
    || new Set(value.configuration.map(item => isObject(item) ? item.id : null)).size !== value.configuration.length
    || value.configuration.some(item => !isObject(item) || !hasKeys(item, ['id', 'value', 'declaration'])
      || typeof item.id !== 'string' || !item.id || item.id.length > 256
      || typeof item.declaration !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(item.declaration)
      || !(typeof item.value === 'boolean' || typeof item.value === 'string' && item.value.length > 0 && item.value.length <= 256))))
    throw new Error('ACP requires exact bounded configuration selections')
  if (value.operation === 'inspect' && hasKeys(value, ['operation'], ['session'])) return value as ACPSessionOperation
  if (value.operation === 'open' && hasKeys(value, ['operation', 'native']) && isReference(value.native as Json)) return value as ACPSessionOperation
  if (value.operation === 'prompt' && hasKeys(value, ['operation', 'content'], ['session', 'configuration', 'from'])) {
    promptParts(value.content as Json)
    if (value.from !== undefined) validateMessage(isObject(value.from) ? {...value.from, content: value.content} : value.from, false)
    return value as ACPSessionOperation
  }
  if (value.operation === 'configure' && hasKeys(value, ['operation', 'session', 'revision', 'id', 'value'], ['configuration'])
    && typeof value.session === 'string' && typeof value.revision === 'string' && /^sha256:[a-f0-9]{64}$/.test(value.revision)
    && typeof value.id === 'string' && value.id.length > 0 && value.id.length <= 256
    && (typeof value.value === 'boolean' || typeof value.value === 'string' && value.value.length > 0 && value.value.length <= 256)) return value as ACPSessionOperation
  throw new Error('ACP session operation is invalid')
}

// A caller's explicit configuration input, like a native routine's settings,
// is distinct from the native process's observed current state. No new store.
// Definitions fence reapplication when options change across process openings.
export function acpSessionConfiguration(metadata: ACPSessionMetadata): ACPSessionConfiguration {
  return metadata.configOptions != null ? metadata.configOptions.map(({currentValue, ...declaration}) => ({
    id: declaration.id, value: currentValue, declaration: address({method: 'session/set_config_option', ...declaration}),
  })) : metadata.modes ? [{id: 'mode', value: metadata.modes.currentModeId,
    declaration: address({method: 'session/set_mode', availableModes: metadata.modes.availableModes})}] : []
}

export function promptParts(content: Json): readonly Part[] {
  const parts = typeof content === 'string' ? [{text: content}] : readContent(content)?.parts
  if (!parts?.length || parts.length > 32) throw new Error('ACP accepts text or at most 32 content parts')
  // ACP sets no size on content; the frame it travels in bounds a prompt.
  let nonempty = false
  for (const part of parts) {
    if ('text' in part) nonempty ||= !!part.text.trim()
    else if (!('data' in part)) {
      nonempty = true
      if (part.filename && part.filename.length > 1024) throw new Error('ACP attachment name exceeds its allowance')
      if ('url' in part && part.url.length > 8192) throw new Error('ACP attachment link exceeds its allowance')
    }
  }
  if (!nonempty) throw new Error('ACP accepts nonempty content')
  return parts
}

/** A prompt delivering a port message is told where that message came from,
 * as a model is told it. */
export function promptContent(request: Extract<ACPSessionOperation, {operation: 'prompt'}>): Json {
  return request.from ? portMessage({...request.from, content: request.content}) : request.content
}

// Validate the complete input before returning anything that can be dispatched.
// Resource links are references, never host paths or automatically fetched bytes.
export function acpSessionPrompt(content: Json, capabilities: AgentCapabilities, embeddedBlob = true): ContentBlock[] {
  return promptParts(content).flatMap(part => [...sourceBlocks(part), promptBlock(part, capabilities, embeddedBlob)])
}

// Where a part came from goes before it, as a model is told it.
export function sourceBlocks(part: Part): ContentBlock[] {
  const text = provenanceEvidence(part)
  return text === undefined ? [] : [{type: 'text', text}]
}

// One part of validated content as its ACP block, read as a model reads it: a
// data part as its JSON text and a retained file as its descriptor.
export function promptBlock(content: Part, capabilities: AgentCapabilities, embeddedBlob = true): ContentBlock {
  const part = modelPart(content)
  if ('text' in part) return {type: 'text', text: part.text}
  if ('url' in part) return {type: 'resource_link', uri: part.url, name: part.filename ?? 'Attachment', mimeType: part.mediaType}
  const media = new MediaType(part.mediaType), kind = media.type
  if (kind === 'image' || kind === 'audio') {
    if (!capabilities.promptCapabilities?.[kind]) throw new Error(`This agent does not accept ${kind} attachments. Nothing was sent.`)
    return {type: kind, data: part.raw, mimeType: part.mediaType}
  }
  if (!capabilities.promptCapabilities?.embeddedContext) throw new Error('This agent does not accept embedded files. Nothing was sent.')
  const resource = {uri: 'urn:berry:attachment:' + address({mediaType: part.mediaType, raw: part.raw}).slice(7), mimeType: part.mediaType}
  // ACP distinguishes text resources from opaque bytes. Preserve the exact
  // admitted Unicode, including BOM/CRLF; never substitute invalid sequences.
  if (media.textual) {
    const charset = media.parameters.charset?.toLowerCase()
    if (charset && !['utf-8', 'utf8', 'us-ascii'].includes(charset))
      throw new Error('Text attachments require UTF-8 or US-ASCII encoding. Nothing was sent.')
    const bytes = Buffer.from(part.raw, 'base64')
    if (charset === 'us-ascii' && bytes.some(byte => byte > 127)) throw new Error('The attachment is not valid US-ASCII. Nothing was sent.')
    let text: string
    try {text = decodeUtf8(bytes)}
    catch {throw new Error('The attachment is not valid UTF-8 text. Nothing was sent.')}
    return {type: 'resource', resource: {...resource, text}}
  }
  if (!embeddedBlob) throw new Error('This connection accepts text files, but not binary documents. Nothing was sent.')
  return {type: 'resource', resource: {...resource, blob: part.raw}}
}

export function acpSessionSettings(session: string, metadata: ACPSessionMetadata, capabilities: AgentCapabilities, embeddedBlob = true, files = false): ConversationSettings {
  const options: ConversationSetting[] = metadata.configOptions != null ? metadata.configOptions.map(option => ({
    id: option.id, name: option.name, ...(option.description ? {description: option.description} : {}),
    ...(option.type === 'boolean' ? {type: 'boolean' as const, value: option.currentValue} : {
      type: 'select' as const, value: option.currentValue,
      choices: option.options.flatMap(item => 'group' in item ? item.options.map(choice => ({value: choice.value, name: choice.name, group: item.name,
        ...(choice.description ? {description: choice.description} : {})}))
        : [{value: item.value, name: item.name, ...(item.description ? {description: item.description} : {})}]),
    }),
  })) : metadata.modes ? [{id: 'mode', name: 'Mode', type: 'select', value: metadata.modes.currentModeId,
    choices: metadata.modes.availableModes.map(mode => ({value: mode.id, name: mode.name, ...(mode.description ? {description: mode.description} : {})}))}] : []
  const attachments: ConversationSettings['attachments'][number][] = ['link']
  if (files || capabilities.promptCapabilities?.image) attachments.push('image')
  if (files || capabilities.promptCapabilities?.audio) attachments.push('audio')
  if (files || capabilities.promptCapabilities?.embeddedContext) attachments.push(files || embeddedBlob ? 'file' : 'text-file')
  const result: ConversationSettings = {type: 'conversation.settings', revision: address({session, configuration: acpSessionConfiguration(metadata), attachments}), options, attachments}
  if (!readConversationSettings(result)) throw new Error('Native settings exceed the supported presentation bounds')
  return result
}
