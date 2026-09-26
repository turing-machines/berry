import { compare } from '../utils/string.ts'
import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { bundleLimits } from '../machine/memory/bundle.ts'
import type { Source } from '../routines/compile.ts'

export function loadSources(path: string): readonly Source[] {
  const sources: Source[] = []
  let bytes = 0
  function visit(current: string, depth: number): void {
    if (depth > 128) throw new Error('Source directory depth exceeds 128 levels')
    const stat = lstatSync(current)
    if (stat.isFile()) {
      bytes += stat.size
      if (bytes > bundleLimits.bytes || sources.length >= bundleLimits.values) throw new Error('Source limit exceeded')
      sources.push({ path: current, content: readFileSync(current, 'utf8') })
    } else if (stat.isDirectory()) {
      for (const entry of readdirSync(current, { withFileTypes: true }).sort((a, b) => compare(a.name, b.name))) {
        if (entry.isSymbolicLink()) throw new Error('Source entries must be regular files or directories')
        if (entry.isDirectory() || entry.name.endsWith('.md')) visit(join(current, entry.name), depth + 1)
      }
    } else throw new Error('Source must be a regular file or directory')
  }
  visit(path, 0)
  if (!sources.length) throw new Error('Source directory contains no Markdown files')
  return Object.freeze(sources.map(source => Object.freeze(source)))
}
