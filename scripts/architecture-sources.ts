import {existsSync, globSync, readFileSync, readdirSync} from 'node:fs'
import {join} from 'node:path'

export const standaloneProject = 'scripts/tsconfig.standalone.json'
const present = (path: string) => existsSync(new URL('../' + path, import.meta.url))
const ui = present('berry-ui/renderers/package.json')
export const architectureConfigurations = ['tsconfig.json', standaloneProject, ...(ui ? ['scripts/tsconfig.clients.json'] : [])]
export const architectureRoots = ['runtime', 'server', 'adapters', 'packages', 'host', 'utils', 'cli', 'sdk']

export function authoredManifests(root: string) {
  return globSync(['packages/**/berry.json', 'agents/**/berry.json'], {cwd: root, exclude: ['**/node_modules/**']}).sort()
}

// The checker and its cache read the same source inventory. Test bodies are
// typechecked separately and do not participate in this architecture graph.
export function architectureSources(root: string) {
  const files = (directory: string): string[] => !existsSync(join(root, directory)) ? [] : readdirSync(join(root, directory), {withFileTypes: true})
    .filter(entry => entry.name !== 'node_modules').flatMap(entry => entry.isDirectory()
      ? files(`${directory}/${entry.name}`) : /\.tsx?$/.test(entry.name) && !entry.name.endsWith('.test.ts') ? [`${directory}/${entry.name}`] : [])
  // The architecture project names the shared UI sources once.
  const project = JSON.parse(readFileSync(join(root, 'scripts/tsconfig.clients.json'), 'utf8')) as {include: string[]; exclude: string[]}
  const javascript = architectureConfigurations.includes('scripts/tsconfig.clients.json')
    ? globSync(project.include, {cwd: join(root, 'scripts'), exclude: project.exclude}).map(path => join('scripts', path).replaceAll('\\', '/')).filter(path => !path.endsWith('.test.ts')) : []
  return {javascript, files: [...architectureRoots.flatMap(files), ...javascript]}
}
