import { createReadStream, existsSync } from "node:fs"
import { join } from "node:path"
import type { Hash } from "./tape/hash.ts"
import type { Listener } from "./model/model.ts"
import { readCatalog } from "./model/catalog.ts"
import { assembleModel } from "./adapters/assemble.ts"
import { FileBlobStore, FileMedium, FileRef } from "./adapters/file-storage.ts"
import { hostClock } from "./adapters/host-clock.ts"
import { WEB_SEARCH_TOOL, serperSearch } from "./adapters/serper.ts"
import { WEB_FETCH_TOOL, webFetch } from "./adapters/web-fetch.ts"
import { SHELL_TOOL, shellRun } from "./adapters/shell.ts"
import { openTape } from "./tape/tape.ts"
import { WatchableTape } from "./tape/watch.ts"
import type { Processor } from "./processor/processor.ts"
import { createProcessor } from "./processor/processor.ts"
import { limitsOf } from "./processor/limits.ts"
import { DATE_TOOL, dateRead } from "./world/clock.ts"
import { RECORDS_CAP, importBundle } from "./world/bundle.ts"
import type { BlockReader } from "./tape/closure.ts"
import { tips } from "./tape/closure.ts"
import { Port, bootOf } from "./world/port.ts"

/**
 * THE MACHINE — one composition, read by every shippable (the endpoint,
 * the console): the tape and its leaf store in the machine's directory,
 * the durable root, the compute organ from the catalog, the world's
 * tools declared and served together (a tool whose key is missing is not
 * declared — a dead tool states nobody — and `missing` says why), the
 * processor over them, and the port holding the one computation. One
 * directory is one machine; the machine has no disk — its memory is the
 * tape, and nothing but the tape, its leaves and the durable root stands
 * in its directory.
 *
 * THE START takes a CLOSURE, optionally, and the start parameters — nothing
 * else: the machine starts from the closure when one was given (the tape
 * takes it in by the import law, world/bundle.ts; the image's root is
 * the first name the boot block holds) and from the bare genesis when
 * none was. Where the closure came from is the world's business — `run
 * dev` folds `seed/` into a bundle with the shell utility
 * (scripts/bundle.ts) and the composition root streams the file in
 * (BERRY_IMAGE); the machine knows no directory, no seed, no file — a
 * closure enters its memory as a stream, always. The port's reset rule
 * (world/port.ts) loads the boot block as the genesis, restores a standing
 * line, or boots again over a changed image. This file is firmware: it
 * composes devices and hands the port the boot block; it decides nothing.
 */
export type MachineOptions = Readonly<{
  dir: string
  /** the closure the machine starts from — a bundle, streamed (a file's read stream, a wire's body); none: the bare genesis */
  image?: AsyncIterable<Uint8Array>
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
  /** the image's root — the closure the machine was started holding; none under the bare genesis */
  image: Hash | undefined
  missing: readonly Readonly<{ tool: string; hint: string }>[]
}>

/** The knobs the environment sets, read ONCE for every composition root
 * (the endpoint, the console): BERRY_DIR (default `.berry` under the repo
 * root), BERRY_IMAGE (the bundle file the machine starts from — the root
 * opens it as a stream; unset — the bare genesis), BERRY_MODEL,
 * BERRY_BUDGET, BERRY_HTTP_MS, BERRY_INLINE_LIMIT. A root overrides what
 * its flags name. */
export const optionsOfEnv = (env: Readonly<{ [key: string]: string | undefined }>, root: string): Pick<MachineOptions, "dir" | "modelName" | "budget" | "httpMs" | "inlineLimit" | "env"> & Readonly<{ imagePath?: string }> => ({
  dir: env["BERRY_DIR"] ?? join(root, ".berry"),
  ...(env["BERRY_IMAGE"] === undefined || env["BERRY_IMAGE"] === "" ? {} : { imagePath: env["BERRY_IMAGE"] }),
  modelName: env["BERRY_MODEL"] ?? "gpt-4o-mini",
  budget: Number(env["BERRY_BUDGET"] ?? 256),
  httpMs: Number(env["BERRY_HTTP_MS"] ?? 30_000),
  inlineLimit: Number(env["BERRY_INLINE_LIMIT"] ?? 65536),
  env,
})

/** THE IMAGE IS ONE CLOSURE: the bundle's records reach from one root — exactly one tip among them, by the tape's own
 * query (tips), never a position in the bundle; several tips, or none, is no image. */
const imageRootOf = (read: BlockReader, committed: readonly Hash[]): Hash => {
  const roots = tips(read, committed)
  if (roots.length !== 1) throw new Error(`image: the bundle holds ${roots.length} roots — an image is one closure with one root; fold one directory, or commit the parts through the door`)
  return roots[0] as Hash
}

/** A bundle file opened as the stream the start takes — for the composition roots (BERRY_IMAGE, `--image`). */
export const bundleFileOf = (path: string): AsyncIterable<Uint8Array> => {
  if (!existsSync(path)) throw new Error(`image: ${path} does not exist — the machine starts from a bundle file (scripts/bundle.ts fold <dir> --out <file>), or from the bare genesis with no image at all`)
  return createReadStream(path) as AsyncIterable<Uint8Array>
}

export const openMachine = async (options: MachineOptions): Promise<Machine> => {
  const catalog = readCatalog(join(import.meta.dirname, "catalog", "models.yaml"))
  const tape = new WatchableTape(openTape(new FileMedium(options.dir), new FileBlobStore(join(options.dir, "blobs"))))
  // THE CLOSURE IN: the tape takes the image by the import law — idempotent (identical records collapse), whole or nothing;
  // its root is the last record of the bundle (leaves before roots). No image: the bare genesis.
  const image = options.image === undefined ? undefined : imageRootOf(tape.read, await importBundle(tape, options.image, RECORDS_CAP))
  const ref = new FileRef(options.dir)
  const model = assembleModel(catalog, options.modelName, options.env, options.listener, { read: tape.read, leaves: tape.leaves }) // the adapter reads payloads off memory by name
  const serperKey = options.env["SERPER_API_KEY"]
  const searchable = serperKey !== undefined && serperKey !== ""
  // THE SHELL is composed only where the operator means it: BERRY_SHELL=1 (a task container, an operator's own host)
  const shelled = options.env["BERRY_SHELL"] === "1"
  const tools = [DATE_TOOL, WEB_FETCH_TOOL, ...(searchable ? [WEB_SEARCH_TOOL] : []), ...(shelled ? [SHELL_TOOL] : [])]
  const handlers = {
    [DATE_TOOL.name]: dateRead({ clock: hostClock }),
    [WEB_FETCH_TOOL.name]: webFetch({ bytes: tape.leaves, inlineLimit: options.inlineLimit, budgetMs: options.httpMs }),
    ...(searchable ? { [WEB_SEARCH_TOOL.name]: serperSearch({ key: serperKey, budgetMs: options.httpMs }) } : {}),
    ...(shelled ? { [SHELL_TOOL.name]: shellRun({ bytes: tape.leaves, inlineLimit: options.inlineLimit, cwd: options.env["BERRY_SHELL_CWD"] ?? process.cwd() }) } : {}),
  }
  // W below the model's own window (catalog `context`, tokens) so the collapse acts before the vendor refuses
  const processor = createProcessor({ tape, ref, model, tools, limits: limitsOf(catalog.models.get(options.modelName)?.context) })
  const port = new Port({
    processor,
    handlers,
    budget: options.budget,
    clock: hostClock,
    boot: bootOf(tape.read, image),
    ...(options.onFault === undefined ? {} : { onFault: options.onFault }),
  })
  return { tape, processor, port, image, missing: searchable ? [] : [{ tool: WEB_SEARCH_TOOL.name, hint: "SERPER_API_KEY is not in the environment" }] }
}
