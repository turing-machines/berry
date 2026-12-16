import {createHash} from 'node:crypto'
import type {FileReader} from '../../utils/file-reader.ts'

// A Workspace version covers every byte of the opened representation, even
// when its caller returns only a text window. The reader owns change detection.
export async function fileVersion(file: FileReader, signal: AbortSignal, visit?: (chunk: Uint8Array) => void): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of file.read(0, file.size, signal)) {
    hash.update(chunk)
    visit?.(chunk)
  }
  signal.throwIfAborted()
  return 'sha256:' + hash.digest('hex')
}
