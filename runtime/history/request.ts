import {Content} from '../memory/content.ts'
import type {PreparedFile} from '../memory/file.ts'
import type {Value} from '../memory/value.ts'
import {address, name} from './name.ts'
import {type History} from './history.ts'
import {CommitRefused, type Journal} from './store.ts'
import type {Receipt} from './receipt.ts'

const attachmentIdentityBytes = 8192
const noFiles: readonly PreparedFile[] = Object.freeze([])

// A caller's request is independent of the journal position and activation.
// Scope prevents equal producer IDs at different recipients from colliding.
export class Request {
  // A recovered tool Call is the same producer. Its full address can exceed the request key's byte limit.
  static keyForCall(call: string): string {return new Content(['send', address(call)], 8192).ref}

  readonly id: string
  readonly input: Content
  readonly body: Content
  readonly files: readonly PreparedFile[]

  constructor(scope: string, id: string, input: Value, byteLimit: number, files: readonly PreparedFile[] = noFiles) {
    this.id = `request/${new Content({scope: address(scope), id: name(id)}, 8192).ref}`
    this.body = new Content(input, byteLimit)
    this.files = files.length ? Object.freeze([...files]) : noFiles
    // Providing a manifest-shaped JSON value and uploading its original bytes
    // are distinct admissions, even when the public input is byte-for-byte equal.
    this.input = this.files.length ? new Content({input: this.body.ref, files: this.files.map(file => file.content.ref)}, byteLimit + attachmentIdentityBytes) : this.body
    Object.freeze(this)
  }

  // A recovered session can retain a smaller allowance than its current host.
  checkLimit(byteLimit: number): void {
    if (this.body.bytes > byteLimit || this.input.bytes > byteLimit + attachmentIdentityBytes) throw new Error('Value exceeds byte limit')
  }

  match(receipt: Receipt | null): Receipt | null {
    if (receipt && (receipt.request !== this.id || receipt.input !== this.input.ref)) {
      throw new CommitRefused('Request identity has a different input')
    }
    return receipt
  }

  async receipt(history: History, journal: Journal): Promise<Receipt | null> {
    return this.match(await history.receipt(journal, this.id))
  }
}
