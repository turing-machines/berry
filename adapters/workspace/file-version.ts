import {createHash} from 'node:crypto'
import type {FileReader} from '../../utils/file-reader.ts'
import {fileVersionFromDigest, fileVersionFromHex, fileVersionPattern, fileVersionSchema, isFileVersion} from '../../utils/workspace-patch.ts'

export {fileVersionFromDigest, fileVersionFromHex, fileVersionPattern, fileVersionSchema, isFileVersion}

// Full 256-bit content digest for byte-exact integrity checks (workspace
// recording deltas and copy/restore transfers).
export async function fileDigest(file: FileReader, signal: AbortSignal, visit?: (chunk: Uint8Array) => void): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of file.read(0, file.size, signal)) {
    hash.update(chunk)
    visit?.(chunk)
  }
  signal.throwIfAborted()
  return 'sha256:' + hash.digest('hex')
}

// A Workspace version covers every byte of the opened representation, even
// when its caller returns only a text window. The reader owns change detection.
export async function fileVersion(file: FileReader, signal: AbortSignal, visit?: (chunk: Uint8Array) => void): Promise<string> {
  return fileVersionFromDigest(await fileDigest(file, signal, visit))
}

export function fileVersionOf(bytes: Uint8Array): string {
  return fileVersionFromHex(createHash('sha256').update(bytes).digest('hex'))
}
