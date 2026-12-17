import {copyFile, cp} from 'node:fs/promises'
import {join} from 'node:path'
import {stageLinuxNodeLibraries} from '../../scripts/cli-build.ts'
import {buildComputerWorker} from '../../scripts/computer-worker.ts'

// Mount only the shipped process helper and its dependencies in the offline
// guest. Keep the task's own "node" on PATH, even for non-Node repositories.
const directory = process.argv[2]!
await buildComputerWorker(process.cwd(), directory)
const executable = join(directory, 'berry-node')
await copyFile(process.execPath, executable)
await stageLinuxNodeLibraries(executable)
for (const part of ['package.json', 'lib', 'build/Release/pty.node']) {
  const path = join('node_modules/node-pty', part)
  await cp(path, join(directory, path), {recursive: true})
}
