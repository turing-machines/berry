import type {Value} from '../runtime/memory/value.ts'
import type {ModelKind} from '../runtime/models/kind.ts'

export type ModelConfig = Readonly<Record<string, Value>>
export type ModelChoice = Readonly<{kind: ModelKind; model?: string; provider?: string; config?: ModelConfig}>
export type ModelPreview = Readonly<{configured: boolean; model: {provider: string; model: string} | null; config?: ModelConfig}>
export type ModelOption = Readonly<{kind: ModelKind; provider: string; model: string; selected: boolean; unavailable?: true; config?: ModelConfig}>
export type ModelSource = Readonly<{provider: string; connected: boolean; reason?: string; credential?: string}>
export type ModelSettings = Readonly<{kinds: readonly ModelKind[]; providers: readonly ModelSource[]; models: readonly ModelOption[]}>
