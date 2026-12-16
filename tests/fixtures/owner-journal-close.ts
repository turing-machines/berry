import {existsSync, writeFileSync} from 'node:fs'
import {basename, join} from 'node:path'
import {OwnerJournal, type OwnerStart} from '../../adapters/computer/owner.ts'

// Pause the real owner's final close before SQLite can release its connection.
// The parent controls this barrier; no product timing hook is introduced.
if (basename(process.argv[1] ?? '') === 'owner-worker.ts') process.once('message', ({directory}: OwnerStart) => {
  const close = OwnerJournal.prototype.close
  OwnerJournal.prototype.close = function () {
    writeFileSync(join(directory, 'closing-journal'), String(process.pid))
    const deadline = Date.now() + 15000, pause = new Int32Array(new SharedArrayBuffer(4))
    while (!existsSync(join(directory, 'release-journal'))) {
      if (Date.now() >= deadline) throw new Error('Journal close witness was not released')
      Atomics.wait(pause, 0, 0, 20)
    }
    close.call(this)
  }
})
