import {execFile, execFileSync} from 'node:child_process'
import {download} from './download.ts'
import {copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {basename, dirname, join} from 'node:path'
import {promisify} from 'node:util'
import {API, SymbolFlags, type Symbol as TypeSymbol} from 'typescript/unstable/sync'
import {isTypeAliasDeclaration, isTypeQueryNode, isTypeReferenceNode, isVariableDeclaration, type Node} from 'typescript/unstable/ast'
import {pythonExecutable} from '../adapters/runners/python.ts'

const execute = promisify(execFile)

// Follow the package's public type exports and their referenced data types.
// Read the emitted declarations the download actually contains.
async function publicTypes(directory: string) {
  const entry = join(directory, 'sdk/node/index.d.ts')
  const config = join(dirname(directory), 'docs-types.json')
  await writeFile(config, JSON.stringify({files: [entry], compilerOptions: {module: 'NodeNext', skipLibCheck: true}}))
  const api = new API()
  try {
    const project = api.updateSnapshot({openProjects: [config]}).getProject(config)!
    const {checker, program} = project
    const module = checker.getSymbolAtLocation(program.getSourceFile(entry)!)!
    const types = new Map<string, string>()
    function include(reference: TypeSymbol | undefined) {
      if (!reference) return
      const symbol = reference.flags & SymbolFlags.Alias ? checker.getAliasedSymbol(reference) : reference
      const handle = symbol.declarations[0]
      if (!handle || !handle.path.startsWith(directory + '/') || types.has(symbol.name)) return
      const declaration = handle.resolve()!
      if (!isTypeAliasDeclaration(declaration) && !isVariableDeclaration(declaration)) return
      types.set(symbol.name, (isVariableDeclaration(declaration) ? 'declare const ' : '') + declaration.getText())
      declaration.forEachChild(visit)
    }
    function visit(node: Node): void {
      if (isTypeReferenceNode(node)) include(checker.getSymbolAtLocation(node.typeName))
      if (isTypeQueryNode(node)) include(checker.getSymbolAtLocation(node.exprName))
      node.forEachChild(visit)
    }
    for (const symbol of checker.getExportsOfModule(module)) {
      const target = symbol.flags & SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol
      if (target.flags & SymbolFlags.TypeAlias) include(target)
      if (symbol.name === 'Berry') target.declarations[0]!.resolve()!.forEachChild(visit)
    }
    return [...types].sort(([a], [b]) => a.localeCompare(b)).map(([name, source]) =>
      '<details>\n<summary>' + name + '</summary>\n\n```ts\n' + source + '\n```\n\n</details>').join('\n\n')
  } finally {api.close()}
}

export async function sdkReference(root: string, directory: string): Promise<string> {
  const stage = await mkdtemp(join(tmpdir(), 'berry-docs-sdk-'))
  try {
    const node = join(stage, 'node'), python = join(stage, 'python'), wheels = join(stage, 'wheels')
    const npm = process.platform === 'win32' ? [process.execPath, join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js')] : ['npm']
    const epoch = execFileSync('git', ['show', '-s', '--format=%ct', 'HEAD'], {cwd: root, encoding: 'utf8'}).trim()
    // Build the independent Node SDK tarball and Python wheel concurrently.
    const buildNode = execute(npm[0]!, [...npm.slice(1), 'run', 'sdk:build', '--', node], {cwd: root, timeout: 120000, maxBuffer: 16 * 1024 * 1024})
    const buildPython = (async () => {
      // A clean source tree keeps previous setuptools outputs out of the new wheel.
      const inputs = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '.'],
        {cwd: join(root, 'sdk/python'), encoding: 'utf8'}).split('\0').filter(Boolean)
      for (const file of inputs) {
        await mkdir(dirname(join(python, file)), {recursive: true})
        await copyFile(join(root, 'sdk/python', file), join(python, file))
      }
      await execute('uv', ['build', '--wheel', '--no-build-logs', '--out-dir', wheels, python], {cwd: root, timeout: 120000,
        maxBuffer: 16 * 1024 * 1024, env: {...process.env, SOURCE_DATE_EPOCH: epoch}})
    })()
    await Promise.all([buildNode, buildPython])
    const built = (await readdir(wheels)).filter(file => file.endsWith('.whl'))
    if (built.length !== 1) throw new Error('Expected one Python SDK wheel')
    const wheel = join(wheels, built[0]!)
    const pythonAPI = execFileSync(pythonExecutable(), ['-I', join(root, 'docs/python-reference.py'), wheel],
      {encoding: 'utf8', timeout: 10000}).trim()
    const {filename} = JSON.parse(await readFile(join(node, 'receipt.json'), 'utf8'))
    const manifest = JSON.parse(await readFile(join(node, 'package/package.json'), 'utf8'))
    const declaration = await readFile(join(node, 'package/sdk/client/api.d.ts'), 'utf8')

    return [
      "import {Tabs, TabsList, TabsTrigger, TabsContent} from 'fumadocs-ui/components/tabs'",
      'Save the SDK download in your application directory. [Run an agent with the SDK](/sdk).',
      '<Tabs groupId="language" persist defaultValue="Node.js">\n<TabsList><TabsTrigger value="Node.js">Node.js</TabsTrigger><TabsTrigger value="Python">Python</TabsTrigger></TabsList>',
      '<TabsContent value="Node.js" id="nodejs">', await download(directory, filename, await readFile(join(node, filename))),
      'Run this in the directory containing your application’s `package.json`. For a new project, create it first with `npm init -y`.',
      `\`\`\`sh\nnpm install ./${filename}\n\`\`\``,
      `Requires Node.js \`${manifest.engines.node}\`.`, '```ts title="sdk/client/api.d.ts"\n' + declaration.trim() + '\n```',
      '</TabsContent>\n<TabsContent value="Python" id="python">', await download(directory, basename(wheel), await readFile(wheel)),
      'Activate your application’s Python virtual environment before installing the wheel.',
      `\`\`\`sh\npython -m pip install ./${basename(wheel)}\n\`\`\``, pythonAPI,
      '</TabsContent>\n</Tabs>',
      '## Public data types\n\nExpand a name used in a method signature. Optional fields carry `?`. The Python client uses the same wire fields in dictionaries. [JSON requests, responses and event frames](/reference/http#start-and-reconnect).',
      await publicTypes(join(node, 'package')),
    ].join('\n\n')
  } finally {await rm(stage, {recursive: true, force: true})}
}
