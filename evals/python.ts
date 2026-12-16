import {lstat, readFile, realpath} from 'node:fs/promises'
import {basename, dirname, join, resolve} from 'node:path'
import {contentDigest} from '../adapters/files/digest.ts'

// The reference interpreter runs inside the trial. Mount its executable and
// import directories read-only. Its enclosing project or home is never mounted.
export async function pythonPaths(executable: unknown): Promise<string[]> {
  if (typeof executable !== 'string' || resolve(executable) !== executable
    || !/^python(?:3(?:\.\d+)?)?$/.test(basename(executable)) || basename(dirname(executable)) !== 'bin') {
    throw new Error('Expected an absolute Python executable in its bin directory')
  }
  const environment = dirname(dirname(executable)), config = join(environment, 'pyvenv.cfg')
  const info = await lstat(config).catch(error => {if (error.code !== 'ENOENT') throw error})
  const selected = await realpath(executable)
  let binary = selected
  const paths = [executable]
  if (info) {
    if (!info.isFile() || info.size > 8192) throw new Error('Invalid Python virtual environment configuration')
    const parameters = await readFile(config, 'utf8')
    const home = /^home = (.+)$/m.exec(parameters)?.[1]?.trim(), version = /^version = (3\.\d+)\.\d+/m.exec(parameters)?.[1]
    if (!home || resolve(home) !== home || basename(home) !== 'bin' || !version) throw new Error('Invalid Python base interpreter')
    binary = await realpath(join(home, 'python' + version))
    const packages = join(environment, 'lib', 'python' + version, 'site-packages')
    if (await realpath(packages) !== packages || !(await lstat(packages)).isDirectory()) throw new Error('Invalid Python site-packages directory')
    paths.push(config, packages)
  }
  if (!/^python3\.\d+$/.test(basename(binary)) || basename(dirname(binary)) !== 'bin' || !(await lstat(binary)).isFile()) {
    throw new Error('Invalid Python base executable')
  }
  // A venv can copy the base executable instead of linking it. Both forms
  // must name the observed interpreter before the input file reaches a trial.
  if (selected !== binary && (dirname(selected) !== dirname(executable) || !(await lstat(selected)).isFile()
    || contentDigest(selected) !== contentDigest(binary))) throw new Error('Python executable differs from its base interpreter')
  const library = join(dirname(dirname(binary)), 'lib', basename(binary))
  if (await realpath(library) !== library || !(await lstat(join(library, 'os.py'))).isFile()) throw new Error('Invalid Python standard library')
  paths.push(binary, library)
  // Some CPython builds link libpython dynamically next to their standard library.
  const libraries = ['.so', '.so.1.0'].map(suffix => join(dirname(library), 'lib' + basename(binary) + suffix))
  for (const shared of libraries) {
    const target = await realpath(shared).catch(error => {if (error.code !== 'ENOENT') throw error})
    if (target) {
      if (!libraries.includes(target) || !(await lstat(target)).isFile()) throw new Error('Invalid Python shared library')
      paths.push(shared)
    }
  }
  return [...new Set(paths)]
}
