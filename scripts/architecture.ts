import { readdirSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
import { API } from 'typescript/unstable/sync'
import * as ts from 'typescript/unstable/ast'

const root = process.cwd()
const roots = ['machine', 'server', 'adapters', 'routines', 'bundles', 'composition', 'apps']
const graph = new Map<string, string[]>()

function files(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => entry.isDirectory()
    ? files(`${directory}/${entry.name}`) : entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') ? [`${directory}/${entry.name}`] : [])
}

function allowed(from: string, to: string): boolean {
  if (to.startsWith('berry/') || to.startsWith('../')) return false
  if (from.startsWith('machine/history/')) return to.startsWith('machine/history/') || to === 'node:crypto'
  if (from.startsWith('machine/control/')) return to.startsWith('machine/history/') || to.startsWith('machine/control/') || to.startsWith('machine/ports/')
  if (from.startsWith('machine/ports/')) return to.startsWith('machine/ports/') || to === 'machine/history/value.ts'
  if (from.startsWith('machine/context/')) return to.startsWith('machine/context/')
    || ['machine/models/generation.ts', 'machine/history/value.ts', 'machine/ports/port.ts'].includes(to)
  if (from.startsWith('machine/models/')) return to.startsWith('machine/models/') || [
    'machine/control/tool.ts', 'machine/control/tool-definition.ts', 'machine/control/step.ts',
    'machine/control/call.ts', 'machine/history/value.ts', 'machine/ports/port.ts',
  ].includes(to)
  if (from.startsWith('machine/')) return to.startsWith('machine/')
  if (from.startsWith('server/')) return to.startsWith('node:') || to.startsWith('server/')
    || ['machine/machine.ts', 'machine/control/clock.ts', 'machine/control/limits.ts', 'machine/history/value.ts', 'machine/ports/port.ts'].includes(to)
  if (from.startsWith('routines/')) return to === 'yaml' || to.startsWith('routines/')
    || (to.startsWith('machine/') && !['machine/control/control.ts', 'machine/control/execution.ts', 'machine/history/history.ts'].includes(to))
  if (from.startsWith('adapters/')) return to.startsWith('node:') || to.startsWith('adapters/')
    || from.startsWith('adapters/anthropic/') && to === '@anthropic-ai/sdk'
    || from.startsWith('adapters/openrouter/') && ['openai', '@typesafe-ai/sdk'].includes(to)
    || (to.startsWith('machine/') && !['machine/machine.ts', 'machine/control/control.ts', 'machine/control/execution.ts', 'machine/history/history.ts'].includes(to))
  if (from.startsWith('bundles/')) return to.startsWith('bundles/') || [
    'machine/control/tool.ts', 'machine/control/tool-definition.ts', 'machine/control/step.ts',
    'machine/control/call.ts', 'machine/history/value.ts',
    'machine/models/catalog.ts', 'machine/models/classification.ts', 'machine/models/generation.ts',
    'machine/ports/port.ts',
  ].includes(to)
  if (from.startsWith('apps/')) return to.startsWith('apps/') || to.startsWith('composition/') || to === 'machine/machine.ts' || to.startsWith('node:')
  return from.startsWith('composition/') && (to === 'yaml' || to.startsWith('node:') || roots.some(area => to.startsWith(`${area}/`) && area !== 'apps'))
}

const api = new API({ cwd: root })
try {
  const snapshot = api.updateSnapshot({ openProjects: [resolve('tsconfig.json')] })
  const project = snapshot.getProject(resolve('tsconfig.json'))!
  for (const file of roots.flatMap(files)) {
    const dependencies: string[] = []
    const source = project.program.getSourceFile(resolve(file))
    if (!source) throw new Error(`Source is outside the checked project: ${file}`)
    function visit(node: ts.Node): void {
      let specifier: ts.Expression | undefined
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) specifier = node.moduleSpecifier
      else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        specifier = node.arguments[0]
        if (!specifier || !ts.isStringLiteral(specifier)) throw new Error(`${file}: computed imports are not permitted`)
      }
      if (specifier && ts.isStringLiteral(specifier)) {
        const text = specifier.text
        const target = text.startsWith('.') ? relative(root, resolve(dirname(file), text)) : text
        if (!allowed(file, target)) throw new Error(`${file} imports outside its boundary: ${target}`)
        if (text.startsWith('.')) dependencies.push(target)
      }
      if (ts.isIdentifier(node) && ['require', 'eval'].includes(node.text)) throw new Error(`${file}: dynamic loading is not permitted`)
      if ((file.startsWith('machine/') || file.startsWith('routines/')) && ts.isIdentifier(node)
        && ['process', 'Date', 'fetch', 'setTimeout', 'setInterval', 'globalThis'].includes(node.text)) {
        throw new Error(`${file}: host capability must be injected: ${node.text}`)
      }
      if ((file.startsWith('machine/') || file.startsWith('routines/')) && ts.isPropertyAccessExpression(node)
        && ts.isIdentifier(node.expression) && node.expression.text === 'Math' && node.name.text === 'random') {
        throw new Error(`${file}: randomness must be injected`)
      }
      node.forEachChild(visit)
    }
    visit(source)
    graph.set(file, dependencies)
  }

  const done = new Set<string>()
  function acyclic(file: string, path: Set<string>): void {
    if (path.has(file)) throw new Error(`Circular dependency at ${file}`)
    if (done.has(file)) return
    path.add(file)
    for (const target of graph.get(file) ?? []) acyclic(target, path)
    path.delete(file)
    done.add(file)
  }
  for (const file of graph.keys()) acyclic(file, new Set())
  console.log(`Architecture checked: ${graph.size} source files, inward dependencies, no cycles`)
} finally { api.close() }
