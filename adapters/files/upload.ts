import {openAsBlob} from 'node:fs'
import {stat} from 'node:fs/promises'

// Node's file-backed Blob streams and checks the selected file for changes,
// but its reported length can wrap at 4 GiB. The receiver checks the declared
// filesystem length against the bytes it actually reads.
export async function fileUploadBody(path: string, type: string) {
  const body = await openAsBlob(path, {type})
  const {size: bytes} = await stat(path)
  return {body, bytes}
}
