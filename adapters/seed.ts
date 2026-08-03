import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { basename, dirname, extname, join, relative } from 'node:path'

import type { Seed } from '../core/genesis.ts'
import { MEDIA } from './shell.ts'

/**
 * The seed on disk: plain files, the machine's editable firmware. The stock
 * seed ships with the code; creating a machine lays a copy into its home
 * (<home>/seed), and boot reads whatever lies there — so editing a file and
 * restarting IS revising the seed, and a fresh home always starts stock.
 *
 * The layout mirrors the image: a file's seed-relative path minus its
 * extension is the cell key. A .json file is the cell's interface value;
 * any other file is the text the cell runs, put on the tape and bound at
 * "text/<name>". system/berry.md + tools/bash.{json,sh} is the whole idea.
 */

/**
 * Where the stock seed ships: beside the code, derived from THIS module's
 * own location — adapters/ sits one level below the package root, so the
 * path survives any move of the callers (the wiring once computed it
 * relative to itself and a relayout aimed it above the repo).
 */
export const STOCK_SEED = new URL('../seed', import.meta.url).pathname

const files = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name))

/**
 * Lay the stock seed into a machine home, file by file, never overwriting:
 * a file the home already has — stock or edited — is the machine's own.
 * New stock files still arrive on upgrade.
 */
export function materializeSeed(stock: string, home: string): string {
  const dir = join(home, 'seed')
  for (const f of files(stock)) {
    const target = join(dir, relative(stock, f))
    if (existsSync(target)) continue
    mkdirSync(dirname(target), { recursive: true })
    copyFileSync(f, target)
  }
  return dir
}

/** Read a seed directory into cells, keyed by path, sorted for a stable tape. */
export function readSeed(dir: string): Seed[] {
  const cells = new Map<string, Seed>()
  const at = (key: string): Seed => {
    let s = cells.get(key)
    if (!s) cells.set(key, (s = { key }))
    return s
  }
  for (const f of files(dir)) {
    const ext = extname(f)
    const key = relative(dir, f).slice(0, -ext.length)
    if (ext === '.json') {
      // The seed is editable firmware: a refusal names the file and the
      // wound, at the cause — never an anonymous crash three layers up.
      try {
        at(key).value = JSON.parse(readFileSync(f, 'utf8'))
      } catch (e: any) {
        throw new Error(`seed file ${f} is not valid JSON: ${String(e?.message ?? e)}`)
      }
    } else {
      const cell = at(key)
      if (cell.text) throw new Error(`seed key "${key}" has two texts — one file per text`)
      cell.text = {
        data: readFileSync(f).toString('base64'),
        media: MEDIA[ext.slice(1).toLowerCase()],
        name: basename(f),
      }
    }
  }
  return [...cells.values()].sort((a, b) => a.key.localeCompare(b.key))
}
