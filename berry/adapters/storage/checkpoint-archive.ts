import { createWriteStream, lstatSync, readFileSync, realpathSync, rmSync } from "node:fs"
import { createHash } from "node:crypto"
import { dirname, isAbsolute, join } from "node:path"
import { pipeline } from "node:stream/promises"
import { create } from "tar"
import type { CheckpointReceipt } from "./machine-checkpoint.ts"

/** A vendor archive transports the standing checkpoint unchanged. Hosts own
 * capture barriers, private staging and the lifetime of the resulting download. */
export class CheckpointArchive {
  async write(source: string, receipt: CheckpointReceipt, destination: string, signal: AbortSignal): Promise<void> {
    if (!isAbsolute(destination) || realpathSync(dirname(destination)) !== dirname(destination)
      || realpathSync(source) !== source) throw new Error("archive requires canonical private paths")
    const manifest = join(source, "manifest.json")
    if (!lstatSync(manifest).isFile() || lstatSync(manifest).size > 64 * 1048576
      || createHash("sha256").update(readFileSync(manifest)).digest("hex") !== receipt.manifestHash) throw new Error("archive checkpoint receipt differs")
    // Checkpoint payload names are generated indexes; tenant paths exist only
    // inside the hashed manifest, never as archive paths or archive links.
    const stream = create({ cwd: source, gzip: true, portable: true, noMtime: true, strict: true,
      filter: (path, stat) => {
        const file = "isFile" in stat && stat.isFile(), directory = "isDirectory" in stat && stat.isDirectory()
        if (!(path === "manifest.json" && file || path === "files" && directory || /^files\/[0-9]+$/.test(path) && file)) throw new Error("archive contains an unexpected checkpoint entry")
        return true
      },
    }, ["manifest.json", "files"])
    const output = createWriteStream(destination, { flags: "wx", mode: 0o600, flush: true })
    let created = false
    output.once("open", () => { created = true })
    try { await pipeline(stream, output, { signal }) }
    catch (error) { if (created) rmSync(destination, { force: true }); throw error }
  }
}
