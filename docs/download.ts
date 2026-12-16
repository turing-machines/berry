import {createHash} from 'node:crypto'
import {mkdir, writeFile} from 'node:fs/promises'
import {join} from 'node:path'

export const downloads = 'downloads'

export async function download(directory: string, name: string, bytes: Uint8Array): Promise<string> {
  const digest = createHash('sha256').update(bytes).digest('hex')
  const path = join(directory, 'public', downloads, digest)
  await mkdir(path, {recursive: true})
  await writeFile(join(path, name), bytes)
  return `[Download ${name}](/${downloads}/${digest}/${name})`
}
