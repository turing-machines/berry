import { stringify } from 'yaml'
import { posix } from 'node:path'
import { address, type Json } from '../../machine/memory/value.ts'
import type { BuildFiles } from '../../composition/development.ts'

// Fixture authoring only. Production callers write a manifest and ordinary files.
export function buildFixture() {
  const entries = new Map<string, Uint8Array>()
  let sequence = 0
  const files: BuildFiles = {
    version: 'manifest-fixture', maxBytes: 1048576,
    async read(path) {
      const content = entries.get(posix.normalize(path))
      if (!content) throw new Error('Missing fixture file: ' + path)
      return {content, version: address(Array.from(content))}
    },
    async list(path) {
      const prefix = posix.normalize(path) + '/', result = new Map<string, string>()
      for (const key of entries.keys()) if (key.startsWith(prefix)) {
        const rest = key.slice(prefix.length), name = rest.split('/')[0]!
        result.set(name, rest.includes('/') ? 'directory' : 'file')
      }
      return [...result].map(([name, type]) => ({name, type}))
    },
  }
  const capture = (input: Record<string, Json>) => {
    const {sources = [], resources = [], requirements: _requirements, entry, ...manifest} = input
    const base = `fixture-${++sequence}`
    for (const source of sources as {path: string; content: string}[]) entries.set(posix.join(base, source.path), Buffer.from(source.content))
    const retained = (resources as {uri: string; mimeType: string; text?: string; blob?: string}[]).map((item, index) => {
      const path = `assets/${index}`
      entries.set(`${base}/${path}`, item.text === undefined ? Buffer.from(item.blob!, 'base64') : Buffer.from(item.text))
      return {uri: item.uri, mimeType: item.mimeType, path}
    })
    entries.set(`${base}/package.yaml`, Buffer.from(stringify({kind: 'library', name: 'test/library', version: '1',
      ...(typeof entry === 'string' ? {kind: 'agent', name: 'test/' + entry.replaceAll('_', '-').toLowerCase(), version: '1', title: entry, description: 'Controlled application fixture', entry} : {}), ...manifest,
      ...(retained.length ? {resources: retained} : {})})))
    return {manifest: `${base}/package.yaml`}
  }
  return {files, capture, entries}
}
