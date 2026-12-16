import {CommitRefused, type Scope} from '../../runtime/history/store.ts'
import {readManifest} from '../../runtime/memory/file.ts'
import type {Content} from '../../runtime/memory/content.ts'
import {FileIntegrity} from './file-integrity.ts'

// The store owns this preparation until discard. Publication can be retried
// after a transaction rolls back, but no further bytes may enter a sealed file.
export class FileUpload {
  readonly #runtime: string
  readonly #session: string
  readonly #file = new FileIntegrity()
  #status: 'open' | 'sealed' | 'discarded' = 'open'

  constructor(scope: Scope) {
    if (scope.journal.kind !== 'session') throw new CommitRefused('File staging requires a session')
    this.#runtime = scope.runtime
    this.#session = scope.journal.id
  }

  append(index: number, bytes: Uint8Array) {
    if (this.#status !== 'open') throw new CommitRefused('File upload is closed')
    try {return this.#file.append(index, bytes)}
    catch {throw new CommitRefused('Invalid file upload boundary')}
  }

  seal(scope: Scope, content: Content | undefined) {
    if (!content || this.#status === 'discarded' || scope.runtime !== this.#runtime
      || scope.journal.kind !== 'session' || scope.journal.id !== this.#session) throw new CommitRefused('Verified file upload is unavailable')
    const manifest = readManifest(content.value)
    try {this.#file.verify(manifest.sha256, manifest.bytes)}
    catch {throw new CommitRefused('File upload differs from its manifest')}
    this.#status = 'sealed'
    return manifest
  }

  discard() {this.#status = 'discarded'}
}
