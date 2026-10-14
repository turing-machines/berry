import {readdirSync} from 'node:fs'
import {join} from 'node:path'

export const architectureRoots = ['machine', 'server', 'adapters', 'components', 'native', 'bundles', 'composition', 'utils', 'clients/cli', 'bench/terminal-bench/src']
export const architectureConfigurations = ['tsconfig.json', 'clients/app/tsconfig.json', 'clients/tsconfig.architecture.json']

// The checker and its cache read the same source inventory. Test bodies are
// typechecked separately and do not participate in this architecture graph.
export function architectureSources(root: string) {
  const files = (directory: string): string[] => readdirSync(join(root, directory), {withFileTypes: true})
    .filter(entry => entry.name !== 'node_modules').flatMap(entry => entry.isDirectory()
      ? files(`${directory}/${entry.name}`) : /\.tsx?$/.test(entry.name) && !entry.name.endsWith('.test.ts') ? [`${directory}/${entry.name}`] : [])
  const javascript = ['clients/desktop', 'clients/ui-kit'].flatMap(directory => readdirSync(join(root, directory))
    .filter(name => /\.(?:[mc]?js|jsx|ts)$/.test(name)).map(name => `${directory}/${name}`))
  return {javascript, files: [...architectureRoots.flatMap(files), ...files('clients/shared'),
    'clients/app/index.ts', 'clients/app/App.tsx', ...files('clients/app/src'), ...javascript]}
}
