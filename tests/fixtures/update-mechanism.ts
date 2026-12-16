import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname, join} from 'node:path'

const temporary = (t: {after(fn: () => void): void}) => {
  const root = mkdtempSync(join(tmpdir(), 'berry-update-'))
  t.after(() => rmSync(root, {recursive: true, force: true}))
  return root
}

const tree = (root: string, files: Record<string, string | Buffer>) => {
  for (const [path, content] of Object.entries(files)) {mkdirSync(dirname(join(root, path)), {recursive: true}); writeFileSync(join(root, path), content)}
  return root
}

// Pseudo-random bytes large enough to span several chunks.
const noise = (seed: number, size: number) => {
  const bytes = Buffer.alloc(size)
  let state = seed
  for (let i = 0; i < size; i++) {state = (Math.imul(state, 1103515245) + 12345) >>> 0; bytes[i] = state >>> 24}
  return bytes
}

export {temporary, tree, noise}
