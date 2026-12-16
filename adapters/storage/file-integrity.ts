import {createHash} from 'node:crypto'
import {fileByteLimit, filePageBytes} from '../../runtime/memory/file.ts'

// Staging and inspection use the same ordered byte sequence. A short page
// ends the file, since the next ordinal must start at a full page boundary.
export class FileIntegrity {
  readonly #hash = createHash('sha256')
  #position = 0

  static pageDigest(bytes: Uint8Array) {return 'sha256:' + createHash('sha256').update(bytes).digest('hex')}

  static isPage(data: unknown): data is Uint8Array {
    return data instanceof Uint8Array && data.length > 0 && data.length <= filePageBytes
  }

  append(ordinal: unknown, data: Uint8Array) {
    if (!Number.isSafeInteger(ordinal) || ordinal !== this.#position / filePageBytes
      || !FileIntegrity.isPage(data) || this.#position + data.length > fileByteLimit)
      throw new Error('Invalid retained file page')
    this.#hash.update(data)
    this.#position += data.length
    return FileIntegrity.pageDigest(data)
  }

  accept(ordinal: unknown, digest: unknown, data: unknown, bytes: number) {
    if (!(data instanceof Uint8Array) || data.length !== Math.min(filePageBytes, bytes - this.#position)
      || this.append(ordinal, data) !== digest) throw new Error('Invalid retained file page')
  }

  verify(digest: string, bytes: number) {
    if (this.#position !== bytes || 'sha256:' + this.#hash.copy().digest('hex') !== digest) throw new Error('Retained file identity mismatch')
  }
}
