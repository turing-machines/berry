import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { dirname, extname, join, relative, resolve, sep } from "node:path"
import { Address } from "../memory/address.ts"
import { BlockDraft } from "../memory/block.ts"
import { Bundle } from "../memory/bundle.ts"
import { CanonicalCodec } from "../memory/codec.ts"
import { Memory } from "../memory/memory.ts"
import { Payload } from "../memory/payload.ts"

export class DirectoryBundle {
  readonly bundle: Bundle
  readonly root: Address

  private constructor(bundle: Bundle, root: Address) {
    this.bundle = bundle
    this.root = root
  }

  static async capture(path: string): Promise<DirectoryBundle> {
    const source = resolve(path)
    const memory = Memory.volatile()
    const files: Record<string, string> = {}
    const references: Address[] = []
    for (const file of DirectoryBundle.files(source)) {
      const name = relative(source, file).split(sep).join("/")
      const address = extname(file).toLowerCase() === ".md"
        ? memory.append(BlockDraft.data([{ kind: "text", text: readFileSync(file, "utf8") }], "world"))
        : (await Payload.write(memory, [new Uint8Array(readFileSync(file))], "application/octet-stream", "world")).descriptor
      files[name] = address.value
      references.push(address)
    }
    const root = memory.append(BlockDraft.data([
      { kind: "json", value: { image: files } },
      ...references.map((block) => ({ kind: "block" as const, block })),
    ], "world"))
    return new DirectoryBundle(Bundle.capture(memory, [root]), root)
  }

  static decode(bytes: Uint8Array): DirectoryBundle {
    const bundle = Bundle.decode(bytes)
    const root = bundle.closure.roots[0]
    if (root === undefined) throw new Error("directory bundle has no root")
    return new DirectoryBundle(bundle, root)
  }

  install(path: string): void {
    const target = resolve(path)
    const memory = Memory.volatile()
    this.bundle.install(memory)
    const root = memory.read(this.root)
    const json = new CanonicalCodec()
    const manifest = root?.content.find((part) => part.kind === "json")
    const value = manifest?.kind === "json" && json.isRecord(manifest.value) ? manifest.value["image"] : undefined
    if (!json.isRecord(value)) throw new Error("image name table is invalid")
    mkdirSync(target, { recursive: true })
    for (const [name, held] of Object.entries(value)) {
      if (typeof held !== "string" || name === "" || name.startsWith("/") || name.split("/").includes("..")) throw new Error("directory image path is invalid")
      const output = resolve(target, name)
      if (output !== target && !output.startsWith(`${target}${sep}`)) throw new Error("directory image path escapes its target")
      const address = Address.parse(held)
      const block = memory.read(address)
      const bytes = block?.body.kind === "data"
        ? new TextEncoder().encode(block.body.content.map((part) => part.kind === "text" ? part.text : "").join(""))
        : Payload.open(memory, address).bytes()
      mkdirSync(dirname(output), { recursive: true })
      writeFileSync(output, bytes)
    }
  }

  static *files(path: string): Iterable<string> {
    for (const entry of readdirSync(path, { withFileTypes: true }).sort((left, right) => left.name.localeCompare(right.name))) {
      const child = join(path, entry.name)
      if (entry.isDirectory()) yield* DirectoryBundle.files(child)
      else if (entry.isFile()) yield child
      else throw new Error(`unsupported directory entry ${child}`)
    }
  }
}
