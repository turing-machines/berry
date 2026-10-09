import type {ComponentState, ComponentContent} from '../contracts.ts'
import type {Tool, ToolResult} from '../../machine/control/tool.ts'
import type {Json} from '../../machine/memory/value.ts'
import type {SecretUse} from '../../machine/secrets.ts'
export type Kind = 'image' | 'clip' | 'music'
export type MediaInput = {prompt: string; seconds?: number; reference?: {$ref: string}}
export const models: Readonly<Record<Kind, string>>
export const tariffs: Readonly<Record<Kind, Readonly<Record<string, string>>>>
export const pricing: Readonly<{source: string; observed_at: string}>
export function clipOperation(name: unknown): name is string
export function downloadURL(uri: string): URL
export function imageQuantities(receipt: unknown): Readonly<Record<string, string>> | undefined
export function imageCeiling(receipt: unknown): Readonly<Record<string, string>> | undefined
export class MediaProvider {
  constructor(options: {state: ComponentState; retain: NonNullable<ComponentContent['retain']>; credential(): Promise<SecretUse>;
    saveBytes(source: AsyncIterable<Uint8Array>, metadata: {mediaType: string; filename: string}, signal: AbortSignal): Promise<Json>;
    send?: typeof fetch; wait(milliseconds: number, signal: AbortSignal): Promise<unknown>})
  execute(kind: Kind, input: MediaInput, call: Parameters<Tool['execute']>[1], image?: {mimeType: string; data: string}): Promise<ToolResult>
  recover(kind: Kind, input: MediaInput, call: Parameters<Tool['execute']>[1]): Promise<ToolResult | undefined>
  observeClip(input: MediaInput, call: Parameters<Tool['execute']>[1], name: string): Promise<ToolResult>
}
