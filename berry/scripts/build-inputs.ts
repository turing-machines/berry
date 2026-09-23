import { createHash } from "node:crypto"
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { parse } from "yaml"

/** A build's identity includes file names, bytes, executable modes and its dependencies. */
export class BuildInputs {
  readonly #root: string
  readonly #files: readonly { path: string; mode: string }[]
  constructor(root: string) {
    this.#root = root
    const paths = [".", ...(existsSync(join(root, "../.github/workflows")) ? ["../.github/workflows"] : [])]
    this.#files = execFileSync("git", ["ls-files", "--stage", "-z", "--", ...paths], { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean).map(line => {
      const tab = line.indexOf("\t")
      return { path: line.slice(tab + 1), mode: line.slice(0, 6) }
    }).filter(file => file.mode !== "160000")
  }

  hash(name: string, includes: (path: string) => boolean, dependencies: readonly string[] = []): string {
    const hash = createHash("sha256").update(JSON.stringify({ format: 1, name, dependencies }))
    const files = this.#files.filter(file => includes(file.path)).sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
    if (!files.length) throw new Error(`No tracked inputs for ${name}`)
    for (const file of files) {
      const bytes = readFileSync(join(this.#root, file.path))
      hash.update(JSON.stringify([file.path, file.mode, bytes.length])).update(bytes)
    }
    return hash.digest("hex")
  }

  public(): Readonly<{ runtime: string; glass: string; desktop: Record<string, string> }> {
    const recipe = this.hash("build-inputs", path => ["scripts/build-inputs.ts", "scripts/build-artifacts.ts", "scripts/ci-plan.ts"].includes(path))
    const runtime = this.hash("runtime", path => /^(adapters|compiler|composition|indexer|llmjson|memory|processor|server|utils|world|seed|catalog)\//.test(path)
      || /^[^/]+\.(ts|json)$/.test(path) || path === "scripts/build.ts" || path.startsWith("scripts/vendor/"), [recipe])
    const glass = this.hash("glass", path => (path.startsWith("clients/app/") && !/\.(md|test\.tsx?|native\.tsx?)$/.test(path) && !path.endsWith("/eas.json"))
      || path === "server/wire.ts" || path.startsWith("utils/"), [recipe])
    const desktop: Record<string, string> = {}
    for (const target of ["win32-x64", "linux-x64", "darwin-arm64", "darwin-x64"]) {
      desktop[target] = this.hash(target, path => (path.startsWith("clients/desktop/") && !path.endsWith(".md")
        && (target.startsWith("win32-") || !path.endsWith(".ps1"))) || path === "scripts/desktop-runtime.ts", [runtime, glass])
    }
    return { runtime, glass, desktop }
  }

  mobile(): Readonly<{ android: string; ios: string }> {
    const workflowPath = "../.github/workflows/mobile.yml"
    const workflow = this.#files.some(file => file.path === workflowPath)
      ? parse(readFileSync(join(this.#root, workflowPath), "utf8")) as { jobs: Record<string, unknown>; env?: unknown; defaults?: unknown }
      : undefined
    const recipe = (platform: string): string => JSON.stringify({ env: workflow?.env, defaults: workflow?.defaults, job: workflow?.jobs[platform] })
    const overridden = new Set(this.#files.filter(file => /\.native\.tsx?$/.test(file.path)).map(file => file.path.replace(".native.", ".")))
    const sources = (path: string): boolean => (path.startsWith("clients/app/") && !overridden.has(path) && !/\.(md|test\.tsx?)$/.test(path))
      || path.startsWith("utils/") || ["server/wire.ts", "scripts/mobile-build.ts", "scripts/build-inputs.ts", "scripts/build-artifacts.ts", "scripts/ci-mobile.ts"].includes(path)
    return { android: this.hash("android-preview", sources, [recipe("android")]), ios: this.hash("ios-simulator", sources, [recipe("ios")]) }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) console.log(JSON.stringify(new BuildInputs(resolve(import.meta.dirname, "..")).public()))
