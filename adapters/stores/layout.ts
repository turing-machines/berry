import {mkdirSync, readFileSync, writeFileSync, linkSync, unlinkSync, openSync, closeSync, fsyncSync} from 'node:fs'
import {join, relative, resolve, isAbsolute, sep} from 'node:path'
import {createHash, randomUUID} from 'node:crypto'

// Physical shard count is durable placement metadata, independent of how many
// worker threads the next process uses. It must not silently rehash saved data.
export function journalLayout(root: string, workers: number) {
  root = resolve(root)
  const directory = join(root, '.journals'), path = join(directory, 'layout.json')
  mkdirSync(directory, {recursive: true, mode: 0o700})
  let text: string
  try {text = readFileSync(path, 'utf8')}
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    const temporary = join(directory, randomUUID() + '.tmp')
    writeFileSync(temporary, JSON.stringify({version: 1, shards: workers}), {mode: 0o600, flag: 'wx', flush: true})
    try {linkSync(temporary, path)}
    catch (error) {if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error}
    finally {unlinkSync(temporary)}
    if (process.platform !== 'win32') {
      const fd = openSync(directory, 'r')
      try {fsyncSync(fd)} finally {closeSync(fd)}
    }
    text = readFileSync(path, 'utf8')
  }
  const layout = JSON.parse(text) as {version?: unknown; shards?: unknown}
  if (layout.version !== 1 || !Number.isSafeInteger(layout.shards) || Number(layout.shards) < 1)
    throw new Error('Invalid shared journal layout')
  const shards = Number(layout.shards)
  const locate = (path: string) => {
    const namespace = relative(root, resolve(path)).split(sep).join('/')
    if (!namespace || namespace === '..' || namespace.startsWith('../') || isAbsolute(namespace)
      || namespace === '.journals' || namespace.startsWith('.journals/'))
      throw new Error('Machine journal must be inside its storage root')
    const shard = createHash('sha256').update(namespace).digest().readUInt32BE() % shards
    return {shard, path: join(directory, shard + '.sqlite'), namespace}
  }
  return Object.assign(locate, {shards})
}
