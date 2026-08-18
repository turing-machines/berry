import type { Model } from "./model.ts"
import type { Catalog } from "./catalog.ts"
import { OpenAIChatModel } from "../adapters/openai-chat.ts"

/**
 * The model abstraction layer: a catalog name becomes a seated compute
 * organ. The entry's protocol picks the adapter; the provider carries the
 * wire; the key comes from the environment variable the provider names.
 */
export const assembleModel = (
  catalog: Catalog,
  name: string,
  env: Readonly<{ [key: string]: string | undefined }> = process.env,
): Model => {
  const entry = catalog.models.get(name)
  if (entry === undefined) {
    throw new Error(`model ${name} is not in the catalog — listed: ${[...catalog.models.keys()].join(", ")}`)
  }
  const key = env[entry.provider.authEnv]
  if (key === undefined || key === "") {
    throw new Error(`model ${name}: set ${entry.provider.authEnv} — the ${entry.provider.name} provider reads its key there`)
  }
  switch (entry.provider.protocol) {
    case "openai-chat":
      return new OpenAIChatModel({
        baseUrl: entry.provider.baseUrl,
        key,
        wire: entry.wire,
        maxTokensParam: entry.provider.maxTokensParam,
        ...(entry.maxOutput === undefined ? {} : { maxOutput: entry.maxOutput }),
        ...(entry.temperature === undefined ? {} : { temperature: entry.temperature }),
      })
  }
}
