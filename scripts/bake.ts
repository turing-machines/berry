import { writeFile } from "node:fs/promises"
import { bakeBundle } from "../composition/bake.ts"

/**
 * The bake CLI (§19.5): compile a seed source tree into the one §5.6
 * bundle and state its identity. The printed tip is the seed's
 * content-addressed version — the same id the boot log states.
 *
 *   npm run bake -- <source-dir> <out.bundle>
 */

const [src, out] = process.argv.slice(2)
if (src === undefined || out === undefined) {
  console.error("usage: bake <source-dir> <out.bundle>")
  process.exit(1)
}

const baked = await bakeBundle(src)
await writeFile(out, baked.bytes)
console.log(`${out}: ${baked.tip} (${baked.blocks} blocks, ${baked.blobs} blobs, ${baked.bytes.byteLength} bytes)`)
