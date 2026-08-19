import type { Model } from "../model/model.ts"
import type { Catalog } from "../model/catalog.ts"
import type { ToolWire, Vision } from "./chat-wire.ts"
import { OpenAIModel } from "./openai.ts"
import { OpenRouterModel } from "./openrouter.ts"

/**
 * The model abstraction layer: a catalog name becomes a seated compute
 * organ. The entry's protocol picks the adapter; the provider carries the
 * wire; the key comes from the environment variable the provider names.
 * The plane reader seats only where the entry reads images — a blind
 * seat gets no vision and every descriptor stays a spelled address.
 */
export const assembleModel = (
  catalog: Catalog,
  name: string,
  env: Readonly<{ [key: string]: string | undefined }> = process.env,
  tools: readonly ToolWire[] = [],
  vision?: Vision,
): Model => {
  let entry = catalog.models.get(name)
  if (entry === undefined) {
    // charitable read: vendor/model is the natural spelling of an OpenRouter
    // wire id — an uncataloged one rides that provider ad hoc, at the
    // modality floor (text): sight is granted by the catalog, never guessed
    const openrouter = catalog.providers.get("openrouter")
    if (openrouter !== undefined && name.includes("/")) {
      entry = { name, provider: openrouter, wire: name, reads: ["text"], emits: ["text"] }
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
    ...(vision === undefined || !entry.reads.includes("image") ? {} : { vision }),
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
