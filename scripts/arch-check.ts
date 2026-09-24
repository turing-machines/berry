import { readdirSync, readFileSync, statSync } from "node:fs"
import { dirname, join, relative, resolve, sep } from "node:path"

/** The executable dependency walls of the new machine. Every import points toward the center. */

const ROOT = resolve(dirname(new URL(import.meta.url).pathname), "..")
const CHECKED = ["machine", "adapters", "routines", "clients"]

/** Node built-ins each ring of the machine may use; any ring not listed may use none. */
const MACHINE_BUILTINS: Readonly<Record<string, readonly string[]>> = {
  "machine/history": ["node:crypto"],
}

const IMPORT = /(?:^|\n)\s*(?:import|export)\s+(?:type\s+)?(?:[^"';]*?\sfrom\s+)?["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g

const sources = (dir: string): string[] => readdirSync(dir).flatMap(name => {
  const path = join(dir, name)
  if (statSync(path).isDirectory()) return sources(path)
  return path.endsWith(".ts") ? [path] : []
})

const ring = (path: string): string => relative(ROOT, path).split(sep).slice(0, 2).join("/")

const violations: string[] = []
for (const top of CHECKED) {
  let files: string[]
  try { files = sources(join(ROOT, top)) } catch { continue }
  for (const file of files) {
    const from = relative(ROOT, file)
    const test = file.endsWith(".test.ts")
    for (const match of readFileSync(file, "utf8").matchAll(IMPORT)) {
      const specifier = match[1] ?? match[2]!
      const deny = (why: string): void => { violations.push(`${from}: ${specifier} — ${why}`) }
      if (specifier.startsWith(".")) {
        const target = relative(ROOT, resolve(dirname(file), specifier))
        if (target.startsWith("..") || target.split(sep)[0] === "berry") { deny("imports outside the new machine"); continue }
        if (test) continue
        if (from.startsWith("machine/") && !target.startsWith("machine/")) deny("the machine imports only the machine")
        if (from.startsWith("adapters/") && !target.startsWith("machine/") && ring(target) !== ring(file)) deny("an adapter imports only the machine and its own folder")
        if (from.startsWith("routines/") && !target.startsWith("machine/") && !target.startsWith("routines/")) deny("routines import only the machine and routines")
        continue
      }
      if (test) continue
      if (from.startsWith("machine/")) {
        const allowed = MACHINE_BUILTINS[ring(file)] ?? []
        if (!allowed.includes(specifier)) deny(`ring ${ring(file)} may import only ${allowed.join(", ") || "the machine"}`)
      }
      if (from.startsWith("routines/")) deny("routines use no packages or host modules")
    }
  }
}

if (violations.length > 0) {
  console.error(`dependency walls broken (${violations.length}):\n${violations.join("\n")}`)
  process.exit(1)
}
console.log("dependency walls hold")
