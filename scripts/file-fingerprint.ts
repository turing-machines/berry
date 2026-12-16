import {createHash} from 'node:crypto'
import {lstatSync, readlinkSync, readdirSync, realpathSync, statSync, existsSync, type BigIntStats} from 'node:fs'
import {resolve} from 'node:path'
import {contentDigest} from '../adapters/files/digest.ts'

// The walker supplies the same file observation to the fingerprint and digest memo.
export type FileDigest = (path: string, stat: BigIntStats) => string

// Content, names and executable bits participate; timestamps never certify a
// cache hit. Missing paths also participate, so adding an optional input misses.
export function fingerprint(root: string, paths: readonly string[], exclude: (path: string) => boolean = () => false,
  fileDigest: FileDigest = contentDigest): string {
  const digest = createHash('sha256')
  const visit = (path: string, ancestors: readonly string[] = []) => {
    if (exclude(path)) return
    const absolute = resolve(root, path)
    digest.update(JSON.stringify(path))
    let stat: BigIntStats | undefined
    try {
      stat = lstatSync(absolute, {bigint: true, throwIfNoEntry: false})
      if (stat?.isSymbolicLink()) {
        stat = statSync(absolute, {bigint: true, throwIfNoEntry: false})
        if (stat) digest.update('link:' + JSON.stringify(readlinkSync(absolute)))
      }
    } catch (error) {
      // Unresolvable paths hash as missing. Surface errors on existing inputs.
      if (existsSync(absolute)) throw error
      stat = undefined
    }
    if (!stat) {digest.update('missing'); return}
    if (stat.isDirectory()) {
      const real = realpathSync.native(absolute)
      if (ancestors.includes(real)) throw new Error('Build file tree contains a symbolic link cycle: ' + path)
      digest.update('directory')
      const parents = [...ancestors, real]
      for (const name of readdirSync(absolute).sort()) visit(path + '/' + name, parents)
    } else if (stat.isFile()) {
      digest.update('file:' + (stat.mode & 0o111n) + ':' + stat.size + ':' + fileDigest(absolute, stat))
    } else throw new Error('Build requires ordinary files: ' + path)
  }
  for (const path of [...new Set(paths)].sort()) visit(path)
  return digest.digest('hex')
}
