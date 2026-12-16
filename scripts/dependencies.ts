import {createHash} from 'node:crypto'
import {spawn} from 'node:child_process'
import {readFileSync, readdirSync} from 'node:fs'
import {mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {setTimeout as delay} from 'node:timers/promises'
import {extractArchive} from '../adapters/distribution/download.ts'
import {each} from '../adapters/distribution/concurrency.ts'

// npm owns resolution, installation and its installed-tree receipt. Admission
// compares that receipt and local package contents with the source lock; it
// never resolves another tree. Hidden lock metadata cannot prove file identity.
// Runtime subprojects have one installation policy in development and packaging.
export const runtimeDependencyProjects = ['adapters/archive', 'adapters/pdf'] as const
export const dependencyProjects = ['', ...runtimeDependencyProjects, 'adapters/acp/bridges']
const withoutOptional: ReadonlySet<string> = new Set(['adapters/acp/bridges'])
type Package = {version?: string; resolved?: string; integrity?: string; optional?: boolean; link?: boolean}
type Lock = {lockfileVersion?: number; packages?: Record<string, Package & Record<string, unknown>>}
const read = (path: string) => JSON.parse(readFileSync(path, 'utf8'))
const sorted = (value: unknown): string => JSON.stringify(Object.entries(typeof value === 'object' && value !== null ? value : {}).sort(([a], [b]) => a.localeCompare(b)))

function packageDifference(packed: string, installed: string, prefix = ''): string | undefined {
  const entries = readdirSync(packed, {withFileTypes: true})
  const actual = new Map(readdirSync(installed, {withFileTypes: true}).map(entry => [entry.name, entry]))
  if (entries.length !== actual.size) {
    for (const {name} of entries) if (!actual.delete(name)) return prefix + name
    return prefix + actual.keys().next().value
  }
  for (const expected of entries) {
    const name = expected.name, found = actual.get(name)
    const source = join(packed, name), target = join(installed, name), path = prefix + name
    if (expected.isDirectory() && found?.isDirectory()) {
      const difference = packageDifference(source, target, path + '/')
      if (difference) return difference
    } else if (!expected.isFile() || !found?.isFile() || !readFileSync(source).equals(readFileSync(target))) return path
  }
}

async function* projectProblems(root: string, project: string) {
  const directory = join(root, project), manifest = read(join(directory, 'package.json'))
  let locked: Lock, installed: Lock
  try {locked = read(join(directory, 'package-lock.json')); installed = read(join(directory, 'node_modules/.package-lock.json'))}
  catch {yield 'Missing or unreadable npm lockfile or installed-tree receipt'; return}
  if (locked.lockfileVersion !== 3 || installed.lockfileVersion !== 3 || !locked.packages?.[''] || !installed.packages) {
    yield 'Expected npm lockfile version 3 and its installed-tree receipt'
    return
  }
  for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'])
    if (sorted(manifest[field]) !== sorted(locked.packages[''][field])) yield 'package.json differs from package-lock.json: ' + field
  for (const path of Object.keys(locked.packages)) {
    if (!path) continue
    const expected = locked.packages[path]!, actual = installed.packages[path]
    if (!actual) {if (!expected.optional) yield 'Missing installed package: ' + path; continue}
    if (expected.optional && withoutOptional.has(project)) yield 'Installed optional package this project omits: ' + path
    if (['version', 'resolved', 'integrity', 'link'].some(field => actual[field] !== expected[field]))
      yield 'Installed package differs from package-lock.json: ' + path
    try {
      const manifest = read(join(directory, path, 'package.json'))
      if (!expected.link && manifest.version !== expected.version) yield 'Installed package version differs: ' + path
    } catch {yield 'Missing or unreadable installed package: ' + path}
    if (expected.resolved?.startsWith('file:') && expected.integrity && !expected.link) {
      const [algorithm, digest] = expected.integrity.split('-', 2)
      let temporary: string | undefined
      try {
        const bytes = readFileSync(resolve(directory, expected.resolved.slice(5)))
        if (createHash(algorithm!).update(bytes).digest('base64') !== digest) {
          yield 'Local archive differs from its locked integrity: ' + path
          continue
        }
        temporary = await mkdtemp(join(tmpdir(), 'berry-dependency-'))
        const archive = join(temporary, 'archive.tgz')
        await writeFile(archive, bytes)
        // Decode the exact verified bytes through the bootstrap-safe extractor.
        await extractArchive(archive, temporary, AbortSignal.timeout(30000))
        const difference = packageDifference(join(temporary, 'package'), join(directory, path))
        if (difference) yield 'Installed package contents differ from locked local archive: ' + path + '/' + difference
      } catch (error) {yield 'Cannot verify locked local archive contents: ' + path + ': ' + (error as Error).message}
      finally {if (temporary) await rm(temporary, {recursive: true, force: true})}
    }
  }
  for (const path of Object.keys(installed.packages))
    if (path && !locked.packages[path]) yield 'Untracked installed package: ' + path
}

export async function dependencyProblems(root: string, projects: readonly string[] = dependencyProjects): Promise<readonly string[]> {
  const problems: string[] = []
  for (const project of projects) {
    for await (const message of projectProblems(root, project)) problems.push((project || '.') + ': ' + message)
  }
  return problems
}

export async function assertDependencies(root: string, projects: readonly string[] = dependencyProjects): Promise<void> {
  const problems = await dependencyProblems(root, projects)
  if (!problems.length) return
  const additional = projects.filter(project => !dependencyProjects.includes(project))
  const scope = !additional.length ? '' : additional.every(project => /^[\w./-]+$/.test(project))
    ? ' -- ' + additional.join(' ') : ' with arguments ' + JSON.stringify(['--', ...additional])
  throw new Error('Dependency tree does not match this source:\n' + problems.join('\n')
    + '\nRun npm run dependencies:install' + scope + ' in this checkout before testing or building. Lockfile changes require an explicit dependency update.')
}

export async function installLockedDependencies(root: string, project: string, npm: string,
  target?: Readonly<{platform: string; arch: string}>): Promise<void> {
  // Reuse an installed tree only when its receipt and local contents match.
  // A target closure is production-only and resolved for that platform.
  if (!target) {
    // The first mismatch requires npm ci. Close the scan before npm replaces its inputs.
    await using problems = projectProblems(root, project)
    if ((await problems.next()).done) return
  }
  const directory = join(root, project)
  const lock = readFileSync(join(directory, 'package-lock.json')), manifest = readFileSync(join(directory, 'package.json'))
  const command = [npm, 'ci', '--ignore-scripts', '--no-audit', '--no-fund', '--prefer-offline',
    ...withoutOptional.has(project) ? ['--omit=optional'] : [],
    ...target ? ['--omit=dev', '--no-bin-links', `--os=${target.platform}`, `--cpu=${target.arch}`] : []]
  for (let attempt = 1; ; attempt++) {
    // npm can retain live sockets after SIGTERM. Acquisition runs no hooks;
    // its deadline must end this process before any retry can be considered.
    const result = await new Promise<{status: number | null; signal: NodeJS.Signals | null; error?: Error; stderr: string}>(resolveRun => {
      const child = spawn(process.execPath, command, {cwd: directory, stdio: ['inherit', 'inherit', 'pipe'], windowsHide: true})
      const chunks: Buffer[] = []
      let bytes = 0
      child.stderr.on('data', (chunk: Buffer) => {
        if (bytes < 8 * 1024 ** 2) {chunks.push(chunk.subarray(0, 8 * 1024 ** 2 - bytes)); bytes += chunk.length}
      })
      let settled = false
      const finish = (outcome: {status: number | null; signal: NodeJS.Signals | null; error?: Error}) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolveRun({...outcome, stderr: Buffer.concat(chunks).toString('utf8')})
      }
      const timer = setTimeout(() => {child.kill('SIGKILL'); finish({status: null, signal: 'SIGKILL', error: new Error('ETIMEDOUT')})}, 300000)
      child.once('error', error => finish({status: null, signal: null, error}))
      child.once('close', (status, signal) => finish({status, signal}))
    })
    process.stderr.write(result.stderr)
    if (!lock.equals(readFileSync(join(directory, 'package-lock.json'))) || !manifest.equals(readFileSync(join(directory, 'package.json'))))
      throw new Error('Dependency inputs changed during installation: ' + directory)
    if (!result.error && result.status === 0) return
    // npm can lose a tarball body after its request retries have completed.
    // Only repeat frozen downloads/extraction: hooks, integrity and access
    // failures, process cancellation and deadlines never authorize a retry.
    if (result.error || result.signal || attempt === 3
      || !/^npm (?:error|ERR!) code (?:ECONNRESET|ETIMEDOUT|EAI_AGAIN)\r?$/m.test(result.stderr))
      throw new Error('Frozen dependency installation failed: ' + directory + ' ('
        + (result.error?.message ?? result.signal ?? 'exit ' + result.status) + ')', {cause: result.error})
    process.stderr.write(`Dependency download interrupted; retry ${attempt + 1}/3 with unchanged locked inputs\n`)
    await delay(attempt * 1000)
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [operation, ...args] = process.argv.slice(2)
  const only = args[0] === '--only'
  if (only) args.shift()
  if (!['check', 'install'].includes(operation!) || only && !args.length || args.some(arg => arg.startsWith('-')))
    throw new Error('Usage: dependencies.ts check|install [--only] [project-directory ...]')
  // npm may reify a file-linked runtime while installing a product. Restore
  // the runtime's own locked development tree after those explicit consumers.
  const root = process.cwd()
  const explicit = [...new Set(args.map(path => path === '.' ? '' : path))]
  const projects = only ? explicit : [...new Set([...explicit, ...dependencyProjects])]
  if (operation === 'install') {
    const {guardWorkload, workloadWorkers} = await import('./workload.ts')
    await guardWorkload()
    const npm = process.env.npm_execpath
    if (!npm) throw new Error('Use npm run dependencies:install')
    const width = workloadWorkers()
    const installProject = async (project: string) => {
      await installLockedDependencies(root, project, npm)
    }
    const core = new Set<string>(dependencyProjects)
    const consumers = projects.filter(project => !core.has(project))
    const runtimeProjects = projects.filter(project => core.has(project))
    if (consumers.length) await each(consumers, width, undefined, installProject)
    if (runtimeProjects.length) await each(runtimeProjects, width, undefined, installProject)
    // Native facilities retain their existing platform preparation owner.
    if (!only) await import('./native-dependencies.ts')
  }
  await assertDependencies(root, projects)
  console.log('Installed dependencies match the source lockfiles')
}
