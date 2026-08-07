import type { BlobId, BlockId } from '../core/block.ts'
import type { Bytes, JsonValue } from '../core/codec.ts'
import type { MessagePart } from '../core/message.ts'

export type LlmMedia = Readonly<{
  kind: 'media'
  block: BlockId
  blob: BlobId
  mediaType: string
  size: number
  bytes: Bytes
}>

export type LlmContent =
  | null
  | boolean
  | number
  | string
  | LlmMedia
  | readonly LlmContent[]
  | Readonly<{ [key: string]: LlmContent }>

export type LlmContextMessage = Readonly<{
  role: 'system' | 'user' | 'assistant' | 'tool_call' | 'tool_result'
  content: LlmContent
}>

export type LlmContext = Readonly<{
  messages: readonly LlmContextMessage[]
  tools: readonly JsonValue[]
}>

export type LlmEvent =
  | Readonly<{ kind: 'text'; text: string }>
  | Readonly<{ kind: 'part'; part: MessagePart }>
  | Readonly<{ kind: 'media'; mediaType: string; bytes: Bytes }>
  | Readonly<{ kind: 'tool_start'; id: string; name: string }>
  | Readonly<{ kind: 'tool_input'; id: string; fragment: string }>
  | Readonly<{ kind: 'tool_end'; id: string }>
