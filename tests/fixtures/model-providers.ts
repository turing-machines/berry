import {AnthropicComponent} from '../../components/anthropic/component.ts'
import {OpenRouterComponent} from '../../components/openrouter/component.ts'
import type {ModelInventory} from '../../machine/models/provider.ts'

// Controlled descriptions exercise capacity and schema failures through the
// real protocol implementations. Production always uses each component's data.
export function describedProviders(data: ModelInventory) {
  return [new OpenRouterComponent(), new AnthropicComponent()].map(provider => {
    const models = data.models.filter(model => model.provider === provider.id)
    const ids = new Set(models.map(model => model.connection))
    provider.describe = () => ({models, preference: data.preference.filter(id => ids.has(id))})
    return provider
  })
}
