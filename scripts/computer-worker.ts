import {copyFile} from 'node:fs/promises'
import {join} from 'node:path'
import {build} from 'esbuild'

// Preserve the source entry names: the Computer forks its owner beside itself.
// Native addons and Chromium are supplied by the selected sandbox image.
export const runnerBridges = ['js-bridge.mjs', 'python-bridge.py'] as const
export const computerWorkerPackages = ['playwright-core', 'node-pty'] as const

export async function buildComputerWorker(root: string, directory: string): Promise<void> {
  await build({
    absWorkingDir: root,
    entryPoints: [...['host-worker', 'owner-worker', 'tunnel-worker'].map(name => ({in: join('adapters/computer', name + '.ts'), out: name})), {in: 'host/package-process.ts', out: 'package-process'}],
    outdir: directory, outExtension: {'.js': '.ts'}, bundle: true,
    platform: 'node', target: 'node24', format: 'esm', external: [...computerWorkerPackages],
    banner: {js: "import {createRequire as workerRequire} from 'node:module'; const require = workerRequire(import.meta.url)"},
  })
  for (const bridge of runnerBridges) {
    await copyFile(join(root, 'adapters/runners', bridge), join(directory, bridge))
  }
}
