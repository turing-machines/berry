import { readFileSync } from "node:fs"
import { join } from "node:path"
import type { Listener } from "./model/model.ts"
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
  processor: Processor
  port: Port
  missing: readonly Readonly<{ tool: string; hint: string }>[]
}>

/** The genesis system text as a flag or the environment states it: the
 * words themselves, or `@path` — a file read once, at genesis. */
export const systemTextOf = (written: string | undefined): string | undefined =>
  written === undefined ? undefined : written.startsWith("@") ? readFileSync(written.slice(1), "utf8") : written

/** The knobs the environment sets, read ONCE for every composition root
 * (the endpoint, the console): BERRY_DIR (default `.berry` under the repo
 * root), BERRY_MODEL, BERRY_BUDGET, BERRY_HTTP_MS, BERRY_INLINE_LIMIT,
 * BERRY_SYSTEM (the text, or @path). A root overrides what its flags name. */
export const optionsOfEnv = (env: Readonly<{ [key: string]: string | undefined }>, root: string): Pick<MachineOptions, "dir" | "modelName" | "budget" | "httpMs" | "inlineLimit" | "env" | "system"> => {
  const system = systemTextOf(env["BERRY_SYSTEM"])
  return {
    dir: env["BERRY_DIR"] ?? join(root, ".berry"),
    modelName: env["BERRY_MODEL"] ?? "gpt-4o-mini",
    budget: Number(env["BERRY_BUDGET"] ?? 64),
    httpMs: Number(env["BERRY_HTTP_MS"] ?? 30_000),
    inlineLimit: Number(env["BERRY_INLINE_LIMIT"] ?? 65536),
    env,
    ...(system === undefined ? {} : { system }),
  }
}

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
    handlers,
    budget: options.budget,
    clock: hostClock,
    ...(options.system === undefined ? {} : { system: options.system }),
    ...(options.onFault === undefined ? {} : { onFault: options.onFault }),
  })
  return { tape, processor, port, missing: searchable ? [] : [{ tool: WEB_SEARCH_TOOL.name, hint: "SERPER_API_KEY is not in the environment" }] }
}
