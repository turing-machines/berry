import { compare } from '../utils/string.ts'
import { lstatSync, readdirSync, readFileSync, openSync, fstatSync, readSync, closeSync, constants } from 'node:fs'
import { join, relative, dirname } from 'node:path'
import { bundleLimits } from '../machine/memory/bundle.ts'
import type { Source } from '../native/compile.ts'
import type { ResourceContent } from '../machine/resources.ts'
import {readFrontmatter} from '../native/references.ts'
import {isObject} from '../utils/object.ts'

export function loadResources(files: readonly Readonly<{ uri: string; mimeType: string; path: string }>[]): readonly ResourceContent[] {
  let bytes = 0
  if (files.length > bundleLimits.values) throw new Error('Resource count exceeds bundle limit')
  return files.map(file => {
    if (!lstatSync(file.path).isFile()) throw new Error('Resource must be a regular file')
    const fd = openSync(file.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = fstatSync(fd)
      if (!stat.isFile()) throw new Error('Resource must be a regular file')
      bytes += 4 * Math.ceil(stat.size / 3)
      if (bytes > bundleLimits.bytes) throw new Error('Resource content exceeds bundle limit')
      const content = Buffer.alloc(stat.size + 1)
      let offset = 0
      while (offset < content.length) {
        const count = readSync(fd, content, offset, content.length - offset, null)
        if (!count) break
        offset += count
      }
      if (offset !== stat.size) throw new Error('Resource size changed during build')
      return { uri: file.uri, mimeType: file.mimeType, blob: content.subarray(0, offset).toString('base64') }
    } finally { closeSync(fd) }
  })
}

export function loadSources(path: string): readonly Source[] {
  const sources: Source[] = []
  const root = lstatSync(path).isDirectory() ? path : dirname(path)
  let bytes = 0
  function visit(current: string, depth: number): void {
    if (depth > 128) throw new Error('Source directory depth exceeds 128 levels')
    const stat = lstatSync(current)
    if (stat.isFile()) {
      bytes += stat.size
      if (bytes > bundleLimits.bytes || sources.length >= bundleLimits.values) throw new Error('Source limit exceeded')
      const content = readFileSync(current, 'utf8')
      if (current !== path && current.endsWith('.md')) {
        const header = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(content)
        if (!header) return
        const metadata = readFrontmatter(header[1]!).value
        if (!isObject(metadata) || !Object.hasOwn(metadata, 'name')) return
      }
      sources.push({ path: relative(root, current).replaceAll('\\', '/'), content })
    } else if (stat.isDirectory()) {
      for (const entry of readdirSync(current, { withFileTypes: true }).sort((a, b) => compare(a.name, b.name))) {
        if (entry.isDirectory() && (entry.name.startsWith('.') || entry.name === 'node_modules')) continue
        if (entry.isSymbolicLink()) throw new Error('Source entries must be regular files or directories')
        if (entry.isDirectory() || /\.(?:md|m?js)$/.test(entry.name)) visit(join(current, entry.name), depth + 1)
      }
    } else throw new Error('Source must be a regular file or directory')
  }
  visit(path, 0)
  if (!sources.length) throw new Error('Source directory contains no routine or module files')
  return Object.freeze(sources.map(source => Object.freeze(source)))
}
