import type {ModelProvider} from '../machine/models/provider.ts'
import {AnthropicComponent} from '../components/anthropic/component.ts'
import {OpenRouterComponent} from '../components/openrouter/component.ts'

// Offline catalog construction uses the same pure provider implementations.
// Runtime admission uses only the machine's selected, active components.
export const modelProviders: readonly ModelProvider[] = Object.freeze([new AnthropicComponent(), new OpenRouterComponent()])
