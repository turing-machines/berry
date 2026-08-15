// The ONE bundling recipe for the shell — used by the CLI (`npm run
// bundle`), the dev launcher and CI alike, with the version read from
// package.json so the announced version can never drift from the
// released one. Cross-platform by construction: no shell syntax.
import { build } from "esbuild"
import { readFileSync } from "node:fs"
import { fileURLToPath, pathToFileURL } from "node:url"
import { dirname, join } from "node:path"

const here = dirname(fileURLToPath(import.meta.url))

export const buildShell = async () => {
  const version = JSON.parse(readFileSync(join(here, "package.json"), "utf8")).version
  await build({
    absWorkingDir: here,
    entryPoints: ["src/main.ts", "src/preload.ts"],
    bundle: true,
    platform: "node",
    external: ["electron"],
    format: "cjs",
    outdir: "dist",
    outExtension: { ".js": ".cjs" },
    define: { SHELL_VERSION: JSON.stringify(version) },
  })
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await buildShell()
}
