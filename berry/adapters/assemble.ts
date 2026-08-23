import type { Model, Listener } from "../model/model.ts"
import type { Catalog } from "../model/catalog.ts"
import { ChatModel } from "./chat-model.ts"
import type { BlockReader } from "../tape/closure.ts"
import type { BlobStore } from "../tape/blob-store.ts"

/**
 * The model abstraction layer: a catalog name becomes a configured compute
 * organ. The entry's protocol picks the dialect row; the provider carries
 * the wire; the key comes from the environment variable the provider
 * names. The step's tools ride the compiled window, never the organ.
 */
export const assembleModel = (
  catalog: Catalog,
  name: string,
  env: Readonly<{ [key: string]: string | undefined }> = process.env,
  listener?: Listener,
  memory?: Readonly<{ read: BlockReader; leaves: Pick<BlobStore, "read" | "has"> }>,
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
  return new ChatModel({
    protocol: entry.provider.protocol,
    key,
    wire: entry.wire,
    ...(entry.provider.baseUrl === undefined ? {} : { baseUrl: entry.provider.baseUrl }),
    ...(listener === undefined ? {} : { listener }),
    ...(entry.maxOutput === undefined ? {} : { maxOutput: entry.maxOutput }),
    ...(entry.temperature === undefined ? {} : { temperature: entry.temperature }),
    ...(entry.upstream === undefined ? {} : { upstream: entry.upstream }),
    reads: entry.reads,
    ...(memory === undefined ? {} : { memory }),
  })
}
