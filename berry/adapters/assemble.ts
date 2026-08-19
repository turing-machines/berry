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
  vision?: Omit<Vision, "reads">,
): Model => {
  // the catalog is the ONE source of seats: an unknown name refuses with
  // the roster — an ad hoc road once seated a live machine BLIND (an
  // uncataloged name rode the vendor at the text floor, and the operator
  // hunted a "vision bug" that was a silently degraded seat); a seat's
  // modalities are declared in the catalog or the seat does not exist
  const entry = catalog.models.get(name)
  if (entry === undefined) {
    throw new Error(`model ${name} is not in the catalog — listed: ${[...catalog.models.keys()].join(", ")}; add an entry to catalog/models.yaml to seat it`)
  }
  const key = env[entry.provider.authEnv]
  if (key === undefined || key === "") {
    throw new Error(`model ${name}: set ${entry.provider.authEnv} — the ${entry.provider.name} provider reads its key there`)
  }
  // the plane reader seats only where the catalog grants a media
  // modality, and the seat's own reads ride along — the unfold is per
  // modality (image, video), declared, never guessed
  const sighted = entry.reads.some((held) => held === "image" || held === "video")
  const held = {
    key,
    wire: entry.wire,
    ...(tools.length === 0 ? {} : { tools }),
    ...(vision === undefined || !sighted ? {} : { vision: { ...vision, reads: entry.reads } }),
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
