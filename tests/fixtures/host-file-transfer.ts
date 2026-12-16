import {writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {Workspace} from '../../adapters/workspace/workspace.ts'

// The filesystem transfer stalls after writing its bytes but before publication.
// Its real staging and cleanup still belong to Workspace.restoreFile.
const restore = Workspace.prototype.restoreFile
Workspace.prototype.restoreFile = async function(path, source, expected, signal, version) {
  const root = this.root
  const delayed = async function* () {
    yield* source
    await writeFile(join(root, 'entered'), '')
    await delay(36000, undefined, {signal})
  }
  try {return await restore.call(this, path, delayed(), expected, signal, version)}
  finally {await writeFile(join(root, 'settled'), '')}
}
await import('../../adapters/computer/host-worker.ts')
