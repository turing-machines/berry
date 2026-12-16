import {manifestFilename, parsePackageManifest, splitTarget} from '../host/package-manifest.ts'
import {execFileSync} from 'node:child_process'
import {clientPresentation, sourceFiles, sourceChanges, sourceText} from './source-files.ts'
import {existsSync, readFileSync, statSync} from 'node:fs'
import {join, posix, relative, resolve} from 'node:path'
import {suite} from '../evals/suite-schema.ts'
import {repositoryTest, testFiles} from './test-files.ts'
import {previewModule} from './ui-outputs.ts'

const sources = /\.(tsx?|mts|jsx?|mjs|cjs|py|ps1|sh|json)$/
const prose = /\.(?:md|markdown|rst|adoc|txt)$/i
const guide = /^(?:berry-ui\/)?(?:README\.md$|docs(?:-internal)?\/(?!examples\/))/
const specifiers = /(?:\bfrom\s*|\bimport(?:\.meta\.resolve)?\s*\(\s*|\bimport\s+|\brequire\(\s*)['"]([^'"]+)['"]/g
const extensions = ['', '.native', '.web', '.ios', '.android'].flatMap(platform =>
  ['.tsx', '.ts', '.jsx', '.js', '.mjs', '.cjs', '.json'].map(extension => platform + extension))

const previewRecipes = 'berry-ui/renderers/previews.json'
type PreviewPart = {entry: string; inputs?: Record<string, string>; embeds?: Record<string, string>}
type PreviewRecipes = {workers: Record<string, PreviewPart>; renderers: Record<string, PreviewPart>}

const memberSource = (path: string) => path.replace(/\0.*$/s, '')

function currentFile(path: string): boolean {
  try {return statSync(path, {throwIfNoEntry: false})?.isFile() === true}
  catch (error) {
    if (existsSync(path)) throw error
    return false
  }
}

/** The tests a change can affect, as a dependency graph finds them (Bazel's
 * reverse dependencies, Jest --findRelatedTests): every test whose static
 * dependency closure reaches a changed file. Modules own the files and
 * directories they name; sharing a directory does not create a dependency.
 * Changes are the branch's commits since it left `base` plus the working tree. */
export async function changedChecks(root: string, base = 'main', inventory?: readonly string[]) {
  const affected = await dependencies(root, base)
  const candidates = inventory ? inventory.filter(test => affected.has(test)) : [...affected].filter(repositoryTest).sort()
  const tests = candidates.filter(path => currentFile(join(root, path)))
  // Deleted source still needs static checks. A prose-only closure has no
  // product reader, while a document used by code reaches that reader here.
  return {tests, staticChecks: [...affected].some(path => !prose.test(path))}
}

export async function changedTests(root: string, base = 'main', inventory?: readonly string[]): Promise<string[]> {
  return (await changedChecks(root, base, inventory)).tests
}

/** The same graph owns affected selection and the inputs of retained CI evidence. */
export async function sourceDependencies(root: string, entries: readonly string[]): Promise<string[]> {
  if (!entries.length) return []
  const selected = await dependencies(root, entries)
  // A package or a generated module is identified by the tracked source that owns it.
  return [...new Set([...selected].map(memberSource))].sort()
}

async function dependencies(root: string, query: string | readonly string[]) {
  const git = (args: string[]) => execFileSync('git', args, {cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024}).split('\n').filter(Boolean)
  const fork = typeof query === 'string' ? git(['merge-base', 'HEAD', query])[0]! : undefined
  const present = new Set(sourceFiles(root, undefined, true).filter(path => currentFile(join(root, path))))
  const previous = fork ? new Set(sourceFiles(root, fork)) : present
  const known = fork ? new Set([...present, ...previous]) : present
  const edges = new Map<string, Set<string>>(), affected = new Set(fork ? sourceChanges(root, fork) : [])
  const outputs = new Map<string, string>()
  const ordered = [...known].sort()
  const directories = new Map<string, number>()
  // Descendants occupy one contiguous range in repository path order.
  function* inputsAt(path: string) {
    if (known.has(path)) yield path
    const output = outputs.get(path)
    if (output) yield output
    const first = directories.get(path)
    if (first === undefined) return
    const prefix = path === '.' ? '' : path + '/'
    for (let i = first; i < ordered.length && ordered[i]!.startsWith(prefix); i++) yield ordered[i]!
  }
  const connect = (input: string, reader: string) => {
    const key = fork ? input : reader
    let values = edges.get(key)
    if (!values) edges.set(key, values = new Set())
    values.add(fork ? reader : input)
  }
  for (let index = 0; index < ordered.length; index++) {
    const path = ordered[index]!
    for (let parent = posix.dirname(path); !directories.has(parent); parent = posix.dirname(parent)) {
      directories.set(parent, index)
    }
    // Membership covers new untracked files and whole components entering or
    // leaving the captured source. Git supplies edits to existing members.
    if (fork && present.has(path) !== previous.has(path)) affected.add(path)
  }
  const textAt = (path: string) => readFileSync(join(root, path), 'utf8')
  const projectName = present.has('package.json') ? JSON.parse(textAt('package.json')).name : undefined
  // npm's lock owns installed dependency identity, including transitive and
  // local archive inputs. A tooling edit or one package update is not a request
  // to run every test. Compiler configuration still reaches the static gates.
  type Package = {resolved?: string; dependencies?: Record<string, string>; optionalDependencies?: Record<string, string>; peerDependencies?: Record<string, string>}
  type Lock = {path: string; packages?: Record<string, Package>}
  const locks = new Map<string, Lock>()
  for (const path of known) if (posix.basename(path) === 'package-lock.json')
    locks.set(posix.dirname(path), {path})
  const member = (source: string, name: string) => source + '\0' + name
  const dependency = (packages: Record<string, Package>, from: string, name: string): string | undefined => {
    for (let directory = from; ; directory = posix.dirname(directory)) {
      const path = posix.join(directory, 'node_modules', name)
      if (packages[path]) return path
      if (directory === '.') return
    }
  }
  function lockedPackages(scope: Lock) {
    if (scope.packages) return scope.packages
    const lock = scope.path
    const after = present.has(lock) ? JSON.parse(textAt(lock)).packages ?? {} : {}
    const before = !fork || !affected.has(lock) ? undefined : previous.has(lock)
      ? JSON.parse(sourceText(root, fork, lock)).packages ?? {} : {}
    const packages: Record<string, Package> = before ? {...before, ...after} : after
    scope.packages = packages
    for (const [path, value] of Object.entries(packages)) {
      if (!path) continue
      const key = member(lock, path)
      if (before && JSON.stringify(before[path]) !== JSON.stringify(after[path])) affected.add(key)
      if (value.resolved?.startsWith('file:')) connect(posix.join(posix.dirname(lock), value.resolved.slice(5)), key)
      for (const name of Object.keys({...value.dependencies, ...value.optionalDependencies, ...value.peerDependencies})) {
        const target = dependency(packages, path, name)
        if (target) connect(member(lock, target), key)
      }
    }
    return packages
  }
  // Both generated imports name the same compiled preview, including its embedded
  // workers. Plan from the build recipe even before any output or npm install exists.
  const recipes = present.has(previewRecipes) ? textAt(previewRecipes) : undefined, recipeChanged = affected.has(previewRecipes)
  if (recipes || fork && previous.has(previewRecipes)) {
    const current: PreviewRecipes | undefined = recipes ? JSON.parse(recipes) : undefined
    const before: PreviewRecipes | undefined = fork && recipeChanged && previous.has(previewRecipes)
      ? JSON.parse(sourceText(root, fork, previewRecipes)) : undefined
    const parts = (catalog: PreviewRecipes | undefined, name: string) => {
      const renderer = catalog?.renderers[name]
      return catalog && renderer ? [renderer, ...Object.values(renderer.embeds ?? {}).map(id => catalog.workers[id]!)] : []
    }
    const parent = posix.dirname(previewRecipes), build = posix.join(parent, 'build.mjs')
    // The outer build invokes the producer along with unrelated UI builds.
    // Its own source can change that invocation; its sibling outputs are independent.
    const invocation = member(build, 'invocation')
    if (affected.has(build)) affected.add(invocation)
    for (const name of new Set([...Object.keys(current?.renderers ?? {}), ...Object.keys(before?.renderers ?? {})])) {
      const output = member(previewRecipes, name)
      const inputs = parts(current, name)
      if (recipeChanged && JSON.stringify(parts(before, name)) !== JSON.stringify(inputs)) affected.add(output)
      for (const form of ['runtime', 'assets'] as const) outputs.set(previewModule(name, form), output)
      connect(invocation, output)
      connect(posix.join(parent, 'build-previews.mjs'), output)
      connect(output, build)
      for (const part of inputs) {
        for (const input of [part.entry, ...Object.values(part.inputs ?? {})]) {
          const path = posix.join(parent, input)
          const vendor = /^(.*)\/(node_modules\/(?:@[^/]+\/)?[^/]+)/.exec(path)
          connect(vendor ? member(posix.join(vendor[1]!, 'package-lock.json'), vendor[2]!) : path, output)
        }
      }
    }
  }
  function scanModule(file: string, original: string) {
    const directory = posix.dirname(file)
    const prefix = directory === '.' ? '' : directory + '/'
    // Standalone Python entry points import modules from their script directory.
    if (file.endsWith('.py')) {
      for (const match of original.matchAll(/^[ \t]*(?:from[ \t]+([\w.]+)[ \t]+import\b|import[ \t]+([\w., \t]+))/gm)) {
        for (const item of (match[1] ?? match[2]!).split(',')) {
          const name = item.trim().split(/\s+/, 1)[0]!
          if (!name || name.startsWith('.')) continue
          const path = posix.join(directory, name.replaceAll('.', '/') + '.py')
          if (known.has(path)) connect(path, file)
        }
      }
    }
    // Erased type declarations do not load their modules. Static checks own
    // those contracts; retain value imports, including {type T}, whose empty
    // import still executes the module under native TypeScript stripping.
    const text = original.replace(/\b(?:import|export)\s+type\s+(?:\{[^}]*\}|\*(?:\s+as\s+[$\w]+)?|[$\w]+)\s+from\s*(['"])[^'"]+\1/g, '')
    const targets: string[] = []
    const literals = text.replace(specifiers, (_match, name: string) => {
      if (name.startsWith('.')) targets.push(posix.join(directory, name.replace(/[?#].*$/, '')).replace(/\/$/, ''))
      else if (!name.includes(':')) {
        for (let parent = directory; ; parent = posix.dirname(parent)) {
          const lock = locks.get(parent)
          if (lock) {
            const packages = lockedPackages(lock)
            const target = dependency(packages, posix.relative(parent, directory) || '.', name.split('/').slice(0, name.startsWith('@') ? 2 : 1).join('/'))
            if (target) {connect(member(lock.path, target), file); break}
          }
          if (parent === '.') break
        }
      }
      // A component can import a source file through the root package name.
      if (projectName && name.startsWith(projectName + '/')) targets.push(name.slice(projectName.length + 1))
      return ''
    })
    // A location is not a recursive read. In particular new URL('../', ...)
    // and a bare package.json must not connect a reader to the entire repo.
    // Explicit qualified directories remain inputs for discovery/packaging.
    for (const path of targets) {
      const output = outputs.get(path)
      if (output || known.has(path)) {
        connect(output ?? path, file)
        continue
      }
      // Bundlers can select different platform files for the same specifier.
      // A directory import reads its entry module, never the sibling modules.
      if (known.has(posix.join(path, 'package.json'))) {
        // A package manifest can redirect its entry by platform.
        for (const input of inputsAt(path)) if (!prose.test(input)) connect(input, file)
      }
      for (const base of [path, posix.join(path, 'index')]) for (const extension of extensions) {
        const candidate = base + extension, output = outputs.get(candidate)
        if (output || known.has(candidate)) connect(output ?? candidate, file)
      }
    }
    const view = file.endsWith('.tsx') && clientPresentation(file)
    // Publication tooling reads editorial copy. Include it in the forward
    // evidence for the publication, without scheduling product tests on edits.
    const publication = fork && /^(?:berry-ui\/)?(?:scripts|docs)\//.test(file)
    const literalInput = (path: string) => {
      if (!publication || !prose.test(path) || !guide.test(path)) connect(path, file)
    }
    // Consume a comparison method with its literal so its context is known
    // when the scanner reaches the closing quote.
    for (const match of literals.matchAll(/(\.\s*(?:startsWith|endsWith|includes)\(\s*)?(['"`])([^'"`\r\n]+)\2/g)) {
      if (match[1]) continue
      const rest = literals.slice(match.index + match[0].length)
      if (/^\s*\.\s*length\b/.test(rest)) continue
      const value = match[3]!.replace(/[?#].*$/, '')
      if (!/[^./]/.test(value)) continue
      // A bare filename resolves directly beside its reader. Bundled views
      // can also name local assets but cannot enumerate the source checkout.
      const qualified = value.includes('/')
      const local = qualified ? posix.join(directory, value) : prefix + value
      if (view) {
        if (known.has(local)) literalInput(local)
        continue
      }
      // A computed manifest path reads that filename, not every byte under
      // the prefix. Keep the known suffix when the intervening name varies.
      if (!qualified && !known.has(local)) continue
      const suffix = /^\s*\+\s*[\w.$]+\s*\+\s*(['"])(\/[^'"]+)\1/.exec(rest)?.[2]
      if (!qualified) {
        if (!suffix || local.endsWith(suffix)) literalInput(local)
        continue
      }
      for (const path of [posix.normalize(value), local]) {
        const target = path.replace(/\/$/, '')
        for (const dependency of inputsAt(target)) {
          // A directory mention alone does not consume its prose. Explicit
          // filenames, computed suffixes and package capture retain real inputs.
          if (suffix && !dependency.endsWith(suffix)) continue
          if (!suffix && dependency !== target && prose.test(dependency)) continue
          literalInput(dependency)
        }
      }
    }
  }
  async function manifestReader() {
    return async (file: string) => {
      const text = textAt(file)
      try {
        const manifest = parsePackageManifest(JSON.parse(text))
        const base = posix.dirname(file)
        for (const source of Object.values(manifest.dependencies ?? {})) {
          if (source !== '*' && !source.startsWith('sha256:')) connect(posix.join(base, source), file)
        }
        const targets = [
          ...(manifest.main ? [manifest.main] : []),
          ...Object.values(manifest.entries ?? {}),
        ]
        for (const item of targets) {
          connect(posix.join(base, splitTarget(item).file), file)
        }
        if (manifest.ui) {
          const uiTarget = manifest.ui === '.' ? base : posix.join(base, manifest.ui)
          for (const input of inputsAt(uiTarget)) connect(input, file)
        }
      } catch {
        if (!fork) throw new Error('Cannot capture invalid source manifest: ' + file)
        affected.add(file)
      }
    }
  }
  let parseManifest: Awaited<ReturnType<typeof manifestReader>> | undefined
  const scanManifest = async (file: string) => (parseManifest ??= await manifestReader())(file)
  // Invalid manifests still select their readers in an otherwise clean checkout.
  if (fork) {
    for (const file of present) if (posix.basename(file) === manifestFilename) await scanManifest(file)
    if (!affected.size) return affected
    for (const scope of locks.values()) lockedPackages(scope)
  }
  // Reverse lookup needs all possible readers. Forward lookup grows from its
  // roots, visiting each reachable source once even in a cycle.
  const selected = typeof query === 'string' ? present : new Set(query.map(path => outputs.get(path) ?? path))
  for (const file of selected) {
    if (present.has(file) && sources.test(file)) {
      const name = posix.basename(file)
      if (name === manifestFilename) {if (!fork) await scanManifest(file)}
      else if (name !== 'package.json' && name !== 'package-lock.json' && file !== previewRecipes) scanModule(file, textAt(file))
    }
    if (!fork) {
      // A build recipe can reach a locked vendor file without a module import.
      const owner = memberSource(file)
      const lock = owner !== file && posix.basename(owner) === 'package-lock.json' ? locks.get(posix.dirname(owner)) : undefined
      if (lock) lockedPackages(lock)
      for (const input of edges.get(file) ?? []) selected.add(input)
    }
  }
  if (!fork) return selected
  for (const file of affected) for (const reader of edges.get(file) ?? []) affected.add(reader)
  return affected
}

// A missing selection must never turn a quick check into a platform regression.
// Suites remain the reviewed owner of behavioral coverage; --all is deliberate.
export async function selectTests(root: string, args: readonly string[]): Promise<string[]> {
  const options: string[] = [], selection: string[] = []
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!
    if (arg === '--experimental-test-coverage' || /^--test-(name-pattern|skip-pattern|timeout)=.+$/.test(arg)) options.push(arg)
    else if (/^--test-(name-pattern|skip-pattern|timeout)$/.test(arg)) {
      const value = args[++index]
      if (!value || value.startsWith('--')) throw new Error('Missing test option value: ' + arg)
      options.push(arg + '=' + value)
    } else selection.push(arg)
  }
  if (options.length) return [...options, ...await selectTests(root, selection)]
  if (args.length === 1 && args[0] === '--changed') return changedTests(root)
  if (args[0] === '--suite') {
    if (args.length !== 2) throw new Error('Expected --suite <suite.json>')
    const selected = suite(JSON.parse(readFileSync(resolve(root, args[1]!), 'utf8'))).tests
    if (!selected?.length) throw new Error('The selected suite must declare its test files')
    return selectTests(root, selected)
  }
  if (!args.length) throw new Error('Select affected test files (--changed, or their paths), --suite <suite.json>, or --all for full source regression.')
  if (args.length === 1 && args[0] === '--all') {
    return testFiles(root)
  }
  if (args.some(path => !repositoryTest(path) || relative(root, resolve(root, path)).startsWith('..')
    || !currentFile(join(root, path))))
    throw new Error('Expected --changed, repository test files, --suite <suite.json>, or --all')
  return [...new Set(args)]
}
