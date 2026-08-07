import type { LlmConfig } from '../core/binding-view.ts'
import type { LlmContext, LlmEvent } from '../aci/types.ts'

export type { LlmContent, LlmContext, LlmContextMessage, LlmEvent, LlmMedia } from '../aci/types.ts'

export interface Llm {
  generate(config: LlmConfig, context: LlmContext, signal: AbortSignal): AsyncIterable<LlmEvent>
}
