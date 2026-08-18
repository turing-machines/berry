import type { Model } from "./model.ts"
import type { Catalog } from "./catalog.ts"
import type { ToolWire } from "../adapters/chat-wire.ts"
import { OpenAIModel } from "../adapters/openai.ts"
import { OpenRouterModel } from "../adapters/openrouter.ts"

/**
 * The model abstraction layer: a catalog name becomes a seated compute
 * organ. The entry's protocol picks the adapter; the provider carries the
 * wire; the key comes from the environment variable the provider names.
 */
export const assembleModel = (
  catalog: Catalog,
  name: string,
  env: Readonly<{ [key: string]: string | undefined }> = process.env,
  tools: readonly ToolWire[] = [],
): Model => {
  let entry = catalog.models.get(name)
  if (entry === undefined) {
    // charitable read: vendor/model is the natural spelling of an OpenRouter
    // wire id — an uncataloged one rides that provider ad hoc
    const openrouter = catalog.providers.get("openrouter")
    if (openrouter !== undefined && name.includes("/")) {
      entry = { name, provider: openrouter, wire: name }
    } else {
      throw new Error(`model ${name} is not in the catalog — listed: ${[...catalog.models.keys()].join(", ")}`)
    }
  }
  const key = env[entry.provider.authEnv]
  if (key === undefined || key === "") {
    throw new Error(`model ${name}: set ${entry.provider.authEnv} — the ${entry.provider.name} provider reads its key there`)
  }
  const held = {
    key,
    wire: entry.wire,
    ...(tools.length === 0 ? {} : { tools }),
    ...(entry.maxOutput === undefined ? {} : { maxOutput: entry.maxOutput }),
    ...(entry.temperature === undefined ? {} : { temperature: entry.temperature }),
  }
  switch (entry.provider.protocol) {
    case "openai":
      return new OpenAIModel({ ...held, ...(entry.provider.baseUrl === undefined ? {} : { baseUrl: entry.provider.baseUrl }) })
    case "openrouter":
      return new OpenRouterModel(held)
  }
}
