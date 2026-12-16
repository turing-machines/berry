import {existsSync, readdirSync} from 'node:fs'
import {join, posix} from 'node:path'

// Both captured source paths and unpacked qualification trees use these roots.
const testDirectories = ['runtime', 'host', 'adapters', 'packages', 'compilers', 'cli', 'utils', 'tests', 'berry-ui/tests']
const suffix = '.test.ts'

export function repositoryTest(path: string): boolean {
  return path === posix.normalize(path) && !path.includes('\\') && path.endsWith(suffix) && !path.includes('/node_modules/') && testDirectories.some(directory => path.startsWith(directory + '/'))
}

export function testFiles(root: string): string[] {
  const tests: string[] = []
  function visit(directory: string) {
    for (const entry of readdirSync(join(root, directory), {withFileTypes: true})) {
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules') visit(directory + '/' + entry.name)
      } else if (repositoryTest(directory + '/' + entry.name)) tests.push(directory + '/' + entry.name)
    }
  }
  for (const directory of testDirectories) if (existsSync(join(root, directory))) visit(directory)
  return tests.sort()
}
