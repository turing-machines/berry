import { join } from "node:path"
import type { Model, Listener } from "./model/model.ts"
import { readCatalog } from "./model/catalog.ts"
import { assembleModel } from "./adapters/assemble.ts"
import { FileBlobStore, FileMedium, FileRef } from "./adapters/file-storage.ts"
import { hostClock } from "./adapters/host-clock.ts"
import { WEB_SEARCH_TOOL, serperSearch } from "./adapters/serper.ts"
import { WEB_FETCH_TOOL, webFetch } from "./adapters/web-fetch.ts"
import { openTape } from "./tape/tape.ts"
import { WatchableTape } from "./tape/watch.ts"
import type { Processor } from "./processor/processor.ts"
import { createProcessor } from "./processor/processor.ts"
import { DATE_TOOL, dateRead } from "./world/clock.ts"
import { Port } from "./world/port.ts"

/**
 * THE MACHINE — one composition, read by every shippable (the endpoint,
 * the console): the tape and its leaf store in the machine's directory,
 * the durable root, the compute organ from the catalog, the world's tools
 * declared and served together (a tool whose key is missing is not
 * declared — a dead tool states nobody — and `missing` says why), the
 * processor over them, and the port holding the one computation. One
 * directory is one machine.
 */
export type MachineOptions = Readonly<{
  dir: string
  modelName: string
  budget: number
  /** the genesis system text — read once, at genesis */
  system?: string
  httpMs: number
  inlineLimit: number
  env: Readonly<{ [key: string]: string | undefined }>
  /** the transient's watch: the model's pass as it forms */
  listener?: Listener
  /** a run that threw past the loop's own handler */
  onFault?: (error: unknown) => void
}>

export type Machine = Readonly<{
  tape: WatchableTape
  ref: FileRef
  model: Model
  processor: Processor
  port: Port
  missing: readonly Readonly<{ tool: string; hint: string }>[]
}>

export const openMachine = (options: MachineOptions): Machine => {
  const catalog = readCatalog(join(import.meta.dirname, "catalog", "models.yaml"))
  const tape = new WatchableTape(openTape(new FileMedium(options.dir), new FileBlobStore(join(options.dir, "blobs"))))
  const ref = new FileRef(options.dir)
  const model = assembleModel(catalog, options.modelName, options.env, options.listener)
  const serperKey = options.env["SERPER_API_KEY"]
  const searchable = serperKey !== undefined && serperKey !== ""
  const tools = [DATE_TOOL, WEB_FETCH_TOOL, ...(searchable ? [WEB_SEARCH_TOOL] : [])]
  const handlers = {
    [DATE_TOOL.name]: dateRead({ clock: hostClock }),
    [WEB_FETCH_TOOL.name]: webFetch({ bytes: tape.leaves, inlineLimit: options.inlineLimit, budgetMs: options.httpMs }),
    ...(searchable ? { [WEB_SEARCH_TOOL.name]: serperSearch({ key: serperKey, budgetMs: options.httpMs }) } : {}),
  }
  const processor = createProcessor({ tape, ref, model, tools })
  const port = new Port({
    processor,
    tape,
    ref,
    handlers,
    budget: options.budget,
    clock: hostClock,
    ...(options.system === undefined ? {} : { system: options.system }),
    ...(options.onFault === undefined ? {} : { onFault: options.onFault }),
  })
  return { tape, ref, model, processor, port, missing: searchable ? [] : [{ tool: WEB_SEARCH_TOOL.name, hint: "SERPER_API_KEY is not in the environment" }] }
}
