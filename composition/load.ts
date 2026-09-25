import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export function loadRoutines(path: string): readonly string[] {
  const stat = lstatSync(path)
  if (stat.isFile()) return [readFileSync(path, 'utf8')]
  if (!stat.isDirectory()) throw new Error('Routine source must be a regular file or directory')
  const files = readdirSync(path, { withFileTypes: true }).filter(entry => entry.name.endsWith('.md'))
  if (files.some(entry => !entry.isFile())) throw new Error('Markdown entries must be regular files')
  if (!files.length) throw new Error('Routine directory contains no Markdown files')
  return files.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
    .map(entry => readFileSync(join(path, entry.name), 'utf8'))
}
