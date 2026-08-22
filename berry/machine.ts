import { join } from "node:path"
import type { Hash } from "./tape/hash.ts"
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
import { limitsOf } from "./processor/limits.ts"
import { DATE_TOOL, dateRead } from "./world/clock.ts"
import { DISK_DIR, SYSTEM_FILE, diskLeaves, mountDisk, provisionDisk, systemOf } from "./world/disk.ts"
import { TREE_TOOL, treeStore, walk } from "./world/tree.ts"
import { Port } from "./world/port.ts"
import { mediaTypeOfPath } from "./server/wire.ts"

/**
 * THE MACHINE — one composition, read by every shippable (the endpoint,
 * the console): the disk born from the seed, the tape and its leaf store
 * in the machine's directory, the durable root, the compute organ from
 * the catalog, the world's tools declared and served together (a tool
 * whose key is missing is not declared — a dead tool states nobody — and
 * `missing` says why), the processor over them, and the port holding the
 * one computation. One directory is one machine.
 *
 * THE BOOT: the disk's fold is the closure the machine starts from — the
 * composition mounts the disk and hands the port the boot block (the
 * system text, `disk/system.md`, and the disk's root); the port's reset
 * rule (world/port.ts) loads it as the genesis, restores a standing line,
 * or boots again over a changed disk. This file is firmware: it composes
 * devices and reads the boot block; it decides nothing.
 */
export type MachineOptions = Readonly<{
  dir: string
  /** the boot image a new machine's disk is born from */
  seed: string
  modelName: string
  budget: number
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
  /** the disk's root — the tree the machine was started holding */
  disk: Hash
  missing: readonly Readonly<{ tool: string; hint: string }>[]
}>

/** The knobs the environment sets, read ONCE for every composition root
 * (the endpoint, the console): BERRY_DIR (default `.berry` under the repo
 * root), BERRY_SEED (default `seed` under the repo root), BERRY_MODEL,
 * BERRY_BUDGET, BERRY_HTTP_MS, BERRY_INLINE_LIMIT. A root overrides what
 * its flags name. */
export const optionsOfEnv = (env: Readonly<{ [key: string]: string | undefined }>, root: string): Pick<MachineOptions, "dir" | "seed" | "modelName" | "budget" | "httpMs" | "inlineLimit" | "env"> => ({
  dir: env["BERRY_DIR"] ?? join(root, ".berry"),
  seed: env["BERRY_SEED"] ?? join(root, "seed"),
  modelName: env["BERRY_MODEL"] ?? "gpt-4o-mini",
  budget: Number(env["BERRY_BUDGET"] ?? 64),
  httpMs: Number(env["BERRY_HTTP_MS"] ?? 30_000),
  inlineLimit: Number(env["BERRY_INLINE_LIMIT"] ?? 65536),
  env,
})

export const openMachine = async (options: MachineOptions): Promise<Machine> => {
  const catalog = readCatalog(join(import.meta.dirname, "catalog", "models.yaml"))
  const diskDir = join(options.dir, DISK_DIR)
  provisionDisk(options.seed, diskDir) // a new machine's disk is born from the seed; an existing one is its own
  const leaves = diskLeaves(new FileBlobStore(join(options.dir, "blobs")))
  const tape = new WatchableTape(openTape(new FileMedium(options.dir), leaves))
  const disk = await mountDisk(tape, diskDir, leaves, mediaTypeOfPath)
  const system = systemOf(tape.read, disk)
  if (system === undefined) throw new Error(`disk: no ${SYSTEM_FILE} at ${diskDir} — the disk's root carries the system text the machine is born with`)
  const ref = new FileRef(options.dir)
  const model = assembleModel(catalog, options.modelName, options.env, options.listener)
  const serperKey = options.env["SERPER_API_KEY"]
  const searchable = serperKey !== undefined && serperKey !== ""
  const tools = [TREE_TOOL, DATE_TOOL, WEB_FETCH_TOOL, ...(searchable ? [WEB_SEARCH_TOOL] : [])]
  const handlers = {
    [TREE_TOOL.name]: treeStore,
    [DATE_TOOL.name]: dateRead({ clock: hostClock }),
    [WEB_FETCH_TOOL.name]: webFetch({ bytes: tape.leaves, inlineLimit: options.inlineLimit, budgetMs: options.httpMs }),
    ...(searchable ? { [WEB_SEARCH_TOOL.name]: serperSearch({ key: serperKey, budgetMs: options.httpMs }) } : {}),
  }
  // W below the model's own window (catalog `context`, tokens) so the collapse acts before the vendor refuses
  const processor = createProcessor({ tape, ref, model, tools, walk, limits: limitsOf(catalog.models.get(options.modelName)?.context) })
  const port = new Port({
    processor,
    handlers,
    budget: options.budget,
    clock: hostClock,
    boot: { system, image: disk },
    ...(options.onFault === undefined ? {} : { onFault: options.onFault }),
  })
  return { tape, processor, port, disk, missing: searchable ? [] : [{ tool: WEB_SEARCH_TOOL.name, hint: "SERPER_API_KEY is not in the environment" }] }
}
