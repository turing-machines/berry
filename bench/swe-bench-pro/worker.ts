import {execFileSync} from 'node:child_process'
import {copyFile, cp} from 'node:fs/promises'
import {basename, join} from 'node:path'
import {buildComputerWorker} from '../../scripts/computer-worker.ts'

// Mount only the shipped process helper and its dependencies in the offline
// guest. Keep the task's own "node" on PATH, even for non-Node repositories.
const directory = process.argv[2]!
await buildComputerWorker(process.cwd(), directory)
await copyFile(process.execPath, join(directory, 'berry-node'))
const addon = 'node_modules/node-pty/build/Release/pty.node'
for (const path of ['node_modules/node-pty/package.json', 'node_modules/node-pty/lib', addon]) {
  await cp(path, join(directory, path), {recursive: true})
}

// A native PTY and its Node executable require the build host's loader and
// libraries. Scope them to this worker, never the processes it launches.
const linked = execFileSync('ldd', [process.execPath, addon], {encoding: 'utf8', env: {LC_ALL: 'C'}, timeout: 10000})
const libraries = new Set(Array.from(linked.matchAll(/^\s+(?:\S+ => )?(\/\S+) \(0x/gm), match => match[1]!))
for (const path of libraries) await copyFile(path, join(directory, basename(path)))
