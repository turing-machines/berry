import {readdirSync} from 'node:fs'
import {join} from 'node:path'

// The CLI and qualification partition the same repository test inventory.
export function testFiles(root: string): string[] {
  const files = (directory: string): string[] => readdirSync(join(root, directory), {withFileTypes: true})
    .filter(entry => entry.name !== 'node_modules').flatMap(entry => entry.isDirectory()
      ? files(`${directory}/${entry.name}`) : entry.name.endsWith('.test.ts') ? [`${directory}/${entry.name}`] : [])
  return ['machine', 'adapters', 'components', 'native', 'utils', 'tests'].flatMap(files).sort()
}
