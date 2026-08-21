import type { Model, Listener } from "../model/model.ts"
import type { Catalog } from "../model/catalog.ts"
import type { Vision } from "./chat-wire.ts"
import type { ToolDefinition } from "../processor/instructions.ts"
import { MEDIA_MODALITIES } from "./chat-wire.ts"
import { ChatModel } from "./chat-model.ts"

/**
 * The model abstraction layer: a catalog name becomes a configured compute
 * organ. The entry's protocol picks the dialect row; the provider carries
 * the wire; the key comes from the environment variable the provider
 * names. The blob store reader configures only where the entry reads a media
 * modality — a blind model gets no vision and every descriptor stays a
 * written address.
 */
export const assembleModel = (
  catalog: Catalog,
  name: string,
  env: Readonly<{ [key: string]: string | undefined }> = process.env,
  tools: readonly ToolDefinition[] = [],
  vision?: Omit<Vision, "reads">,
  listener?: Listener,
): Model => {
  // the catalog is the ONE source of models: an unknown name refuses with
  // the roster — an ad hoc road once configured a live machine BLIND (an
  // uncataloged name rode the vendor at the text floor, and the operator
  // hunted a "vision bug" that was a silently degraded model); a model's
  // modalities are declared in the catalog or the model does not exist
  const entry = catalog.models.get(name)
  if (entry === undefined) {
    throw new Error(`model ${name} is not in the catalog — listed: ${[...catalog.models.keys()].join(", ")}; add an entry to catalog/models.yaml to model it`)
  }
  const key = env[entry.provider.authEnv]
  if (key === undefined || key === "") {
    throw new Error(`model ${name}: set ${entry.provider.authEnv} — the ${entry.provider.name} provider reads its key there`)
  }
  // the blob store reader configures only where the catalog grants a modality the
  // dialect's media table carries — the unfold is per modality (image,
  // video), declared, never guessed
  const withVision = entry.reads.some((held) => MEDIA_MODALITIES.includes(held))
  return new ChatModel({
    protocol: entry.provider.protocol,
    key,
    wire: entry.wire,
    ...(entry.provider.baseUrl === undefined ? {} : { baseUrl: entry.provider.baseUrl }),
    ...(tools.length === 0 ? {} : { tools }),
    ...(vision === undefined || !withVision ? {} : { vision: { ...vision, reads: entry.reads } }),
    ...(listener === undefined ? {} : { listener }),
    ...(entry.maxOutput === undefined ? {} : { maxOutput: entry.maxOutput }),
    ...(entry.temperature === undefined ? {} : { temperature: entry.temperature }),
  })
}
