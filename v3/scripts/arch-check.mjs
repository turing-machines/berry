#!/usr/bin/env node
// Architecture gate (CI-ready): the layer wall, import cycles, and layer
// purity. Exit 0 = clean; exit 1 prints every violation.
//
//   wall    core -> nothing; ports -> core; aci -> core, ports;
//           machine -> core, ports, aci; adapters -> core, ports;
//           server -> machine, core; composition -> everything
//           plus the CROSS-CUTTING ports below, which every layer speaks
//   cycles  the file-level import graph must be acyclic
//   purity  vendor packages only in adapters/ and composition/;
//           every other layer imports node: builtins and itself only
import { readFile, readdir, stat } from "node:fs/promises"
import { dirname, join, relative, resolve, sep } from "node:path"

const ROOT = resolve(import.meta.dirname, "..")

const ALLOWED = {
  core: ["core"],
  ports: ["ports", "core"],
  aci: ["aci", "core", "ports"],
  machine: ["machine", "core", "ports", "aci"],
  adapters: ["adapters", "core", "ports"],
  server: ["server", "machine", "core"],
  composition: ["composition", "core", "ports", "aci", "machine", "adapters", "server"],
}

/**
 * The wall names the layers a file may reach; these modules are exempt
 * because they are not a WORLD the machine acts on. The server's wall
 * exists so it cannot reach records, blobs or a provider behind the
 * machine's back — that is what "ports" means in that sentence. The
 * diagnostic plane is the opposite kind of contract: an outward window
 * every layer speaks by construction, holding no state and returning
 * nothing. A layer that could not speak it would have to invent a
 * private logger, and a second logger is a second policy.
 */
const CROSSCUTTING = new Set(["ports/log.ts"])

const VENDOR_LAYERS = new Set(["adapters", "composition"])

const listFiles = async (dir) => {
  let entries
  try {
    entries = await readdir(dir)
  } catch {
    return []
  }
  const files = []
  for (const entry of entries.sort()) {
    const path = join(dir, entry)
    if ((await stat(path)).isDirectory()) files.push(...(await listFiles(path)))
    else if (path.endsWith(".ts")) files.push(path)
  }
  return files
}

const IMPORT_RE = /from\s+"([^"]+)"/g

const violations = []
const graph = new Map()
let edgeCount = 0

for (const layer of Object.keys(ALLOWED)) {
  for (const file of await listFiles(join(ROOT, layer))) {
    const source = await readFile(file, "utf8")
    const rel = relative(ROOT, file)
    const edges = []
    for (const match of source.matchAll(IMPORT_RE)) {
      const specifier = match[1]
      if (specifier.startsWith("node:")) continue
      if (!specifier.startsWith(".")) {
        if (!VENDOR_LAYERS.has(layer)) {
          violations.push(`purity: ${rel} imports vendor package "${specifier}" (allowed only in ${[...VENDOR_LAYERS].join(", ")})`)
        }
        continue
      }
      const target = relative(ROOT, resolve(dirname(file), specifier))
      const targetLayer = target.split(sep)[0]
      if (!ALLOWED[layer].includes(targetLayer)) {
        if (!CROSSCUTTING.has(target.split(sep).join("/"))) violations.push(`wall: ${rel} -> ${target}`)
      }
      edges.push(target)
      edgeCount += 1
    }
    graph.set(rel, edges)
  }
}

// Cycle detection: DFS with an explicit path stack.
const state = new Map()
const stack = []
const visit = (node) => {
  const seen = state.get(node)
  if (seen === "done") return
  if (seen === "active") {
    const cycle = [...stack.slice(stack.indexOf(node)), node]
    violations.push(`cycle: ${cycle.join(" -> ")}`)
    return
  }
  state.set(node, "active")
  stack.push(node)
  for (const edge of graph.get(node) ?? []) visit(edge)
  stack.pop()
  state.set(node, "done")
}
for (const node of graph.keys()) visit(node)

if (violations.length > 0) {
  console.error(`arch: ${violations.length} violation(s)`)
  for (const violation of violations) console.error(`  ${violation}`)
  process.exit(1)
}
console.log(`arch ok: ${graph.size} files, ${edgeCount} edges, wall held, no cycles, layers pure`)
