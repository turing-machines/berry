import {fileURLToPath} from 'node:url'
import {execFileSync, spawn, spawnSync} from 'node:child_process'
import {appendFile, cp, mkdir, readFile, rm, writeFile} from 'node:fs/promises'
import {basename, dirname, isAbsolute, join, resolve, sep} from 'node:path'
import {packageTarget} from '../adapters/distribution/release.ts'
import {stagePty} from '../adapters/computer/native-build.ts'
import {bundledBrowsers, bundledChromium} from '../adapters/browser/distribution.ts'
import {nodeDistribution, extractNodeDistribution} from '../adapters/computer/node-distribution.ts'
import {windowsTar} from '../adapters/distribution/download.ts'
import {guardWorkload, workloadWorkers} from './workload.ts'
import {buildCacheDirectory} from './build-cache.ts'
import {releaseSource} from './release-source.ts'
import {repositorySource, sha256, type ReleaseChannel} from './release-transport.ts'
import {buildPublicPackage} from './public-package.ts'

const root = fileURLToPath(new URL('../', import.meta.url))
function execute(program: string, args: string[], env?: NodeJS.ProcessEnv): Promise<void> {
  return new Promise((resolveDone, reject) => {
    const child = spawn(program, args, {cwd: root, windowsHide: true, stdio: 'inherit', timeout: 600000, ...(env && {env})})
    child.once('error', error => reject(new Error('CLI packaging failed: ' + program, {cause: error})))
    child.once('close', (status, signal) => status === 0 && !signal
      ? resolveDone()
      : reject(new Error('CLI packaging failed: ' + program + ' (' + (signal ?? status) + ')')))
  })
}

// The bootstrap and updater consume the same CLI package.
export async function buildCLI(output: string, channel: ReleaseChannel) {
  await guardWorkload()
  const directory = resolve(output), source = releaseSource(), repository = repositorySource(channel), npm = process.env.npm_execpath
  if (!npm) throw new Error('Use npm run cli:build')
  const target = packageTarget(process.platform, process.arch)
  await mkdir(dirname(directory), {recursive: true})
  await mkdir(directory)
  const [platform, arch] = target.split('-') as [string, string]
  // Publish the native files for incremental updates. The bootstrap archive is
  // derived from this same tree for machines that do not have Berry yet.
  const artifact = join(directory, target), files = join(artifact, 'files'), bundle = join(files, 'runtime')
  await mkdir(bundle, {recursive: true})
  const binary = platform === 'win32' ? 'node.exe' : 'bin/node'
  const installer = platform === 'win32' ? 'node_modules/npm' : 'lib/node_modules/npm'
  // Overlap Node distribution extraction with @berry/cli packing and npm install.
  const nodeArchive = (async () => {
    const distribution = await nodeDistribution(platform, arch, join(process.env.BERRY_CI_CACHE_ROOT ?? buildCacheDirectory(root), 'node'), AbortSignal.timeout(300000))
    await extractNodeDistribution(distribution, artifact, [binary, installer])
    return distribution
  })()
  try {
    await buildPublicPackage('cli', join(directory, 'npm'))
    const receipt = JSON.parse(await readFile(join(directory, 'npm/receipt.json'), 'utf8')) as {filename: string}
    await execute(process.execPath, [npm, 'install', '--prefix', bundle, '--ignore-scripts', '--omit=dev', '--no-audit', '--no-fund', '--prefer-offline',
      `--os=${platform}`, `--cpu=${arch}`, join(directory, 'npm', receipt.filename)])
    // Stage disjoint subtrees (native binaries, Chromium, Node + npm) concurrently.
    await Promise.all([
      (async () => {
        stagePty(bundle, platform, arch)
        await rm(join(bundle, 'node_modules/.package-lock.json'))
      })(),
      stageCLIBrowsers(bundle),
      nodeArchive.then(async distribution => {
        await cp(join(artifact, distribution.name, binary), join(bundle, platform === 'win32' ? 'node.exe' : 'node'))
        if (platform === 'linux') {
          // Node 26 needs libatomic even before --help. Its own ELF search path
          // also covers direct execution by detached hosts and update workers.
          const library = 'libatomic.so.1', lib = join(bundle, 'lib')
          const source = execFileSync('gcc', ['-print-file-name=' + library], {encoding: 'utf8'}).trim()
          if (source === library) throw new Error('The native GCC toolchain must supply ' + library)
          await mkdir(lib)
          await cp(source, join(lib, library), {dereference: true})
          await cp('/usr/share/doc/libatomic1/copyright', join(lib, 'libatomic.COPYING'))
          await cp('/usr/share/common-licenses/GPL-3', join(lib, 'GPL-3'))
          await execute('uv', ['tool', 'run', '--from', 'patchelf==0.19.3.0', 'patchelf', '--set-rpath', '$ORIGIN/lib', join(bundle, 'node')])
        }
        await cp(join(artifact, distribution.name, installer), join(bundle, 'node_modules/npm'), {recursive: true, dereference: true})
        await rm(join(artifact, distribution.name), {recursive: true})
      }),
    ])
  } catch (error) {
    await nodeArchive.catch(() => {})
    throw error
  }
  await writeFile(join(bundle, 'build.json'), JSON.stringify(source) + '\n')
  await writeFile(join(bundle, 'repository.json'), JSON.stringify(repository) + '\n')
  const commands = JSON.parse(await readFile(join(bundle, 'node_modules/@berry/cli/package.json'), 'utf8')).bin as Record<string, string>
  for (const [command, entry] of Object.entries(commands)) {
    await writeFile(join(bundle, command), '#!/bin/sh\nberry_program=$(readlink "$0" 2>/dev/null || printf "%s" "$0")\nberry_directory=$(CDPATH= cd -- "$(dirname -- "$berry_program")" && pwd)\nexec "$berry_directory/node" "$berry_directory/node_modules/@berry/cli/' + entry + '" "$@"\n', {mode: 0o755})
    await writeFile(join(bundle, command + '.cmd'), '@echo off\r\n"%~dp0node.exe" "%~dp0node_modules\\@berry\\cli\\' + entry.replaceAll('/', '\\') + '" %*\r\n')
  }
  const tarball = join(files, 'berry.tar.gz')
  if (process.platform === 'win32') {
    await execute(windowsTar(), ['--options', 'gzip:compression-level=1', '-czf', tarball, '-C', bundle, '.'])
  } else {
    const posixFlags = process.platform === 'linux' ? ['--sort=name', '--mtime=@0', '--owner=0', '--group=0',
      '--numeric-owner', '--format=posix', '--pax-option=delete=atime,delete=ctime'] : []
    // Parallel rsyncable gzip keeps bootstrap packaging fast and preserves chunk
    // reuse across releases for unchanged Node and Chromium bytes inside the tarball.
    const pigz = process.platform === 'linux' && spawnSync('pigz', ['--version'], {stdio: 'ignore'}).status === 0
    if (pigz) await execute('tar', [...posixFlags, '-I', `pigz -1 -n -R -p ${workloadWorkers()}`, '-cf', tarball, '-C', bundle, '.'])
    else await execute('tar', [...posixFlags, '-czf', tarball, '-C', bundle, '.'], {...process.env, GZIP: '-1'})
  }
  await writeFile(join(files, 'berry.tar.gz.sha256'), await sha256(tarball) + '\n')
  for (const name of ['install.sh', 'install.ps1']) {
    const template = await readFile(join(root, 'cli', name), 'utf8')
    const origin = repository.origin.replaceAll("'", name === 'install.sh' ? "'\\''" : "''")
    await writeFile(join(files, name), template.replaceAll('@@REPOSITORY@@', () => origin))
  }
  await writeFile(join(directory, 'release.json'), JSON.stringify({id: 'cli', version: '1', ...source, targets: [target]}) + '\n')
  if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, 'target=' + target + '\n')
  return directory
}

// Cache the browser distribution selected by this Playwright install on this host.
// The pinned Playwright CLI owns download selection and its shared installation
// cache. Stage only the directories in its plan, even if other versions coexist.
export async function stageCLIBrowsers(bundle: string) {
  const browsers = bundledBrowsers(bundle)
  const args = [join(bundle, 'node_modules/playwright-core/cli.js'), 'install', 'chromium', '--no-shell', '--no-remove']
  const options = {cwd: bundle, windowsHide: true, encoding: 'utf8', timeout: 30000} as const
  const plan = execFileSync(process.execPath, [...args, '--dry-run'], options)
  const directories = Array.from(plan.matchAll(/^\s*Install location:\s*(.+)$/gm), match => match[1]!.trim())
  const executable = execFileSync(process.execPath, ['-p', "require('playwright-core').chromium.executablePath()"], options).trim()
  const chromium = directories.find(directory => executable.startsWith(directory + sep))
  if (!chromium || !directories.every(isAbsolute)) throw new Error('Unexpected Playwright installation plan')
  execFileSync(process.execPath, args, {...options, stdio: 'inherit', timeout: 1200000})
  await mkdir(browsers)
  for (const directory of directories) {
    if (directory === chromium && process.platform === 'win32')
      await cp(dirname(executable), dirname(bundledChromium(browsers, executable)), {recursive: true, verbatimSymlinks: true})
    else await cp(directory, join(browsers, basename(directory)), {recursive: true, verbatimSymlinks: true})
  }
}

if (import.meta.main) {
  const [channel, output, ...extra] = process.argv.slice(2)
  if (!output || (channel !== 'development' && channel !== 'stage') || extra.length)
    throw new Error('Usage: npm run cli:build -- development|stage OUTPUT')
  await buildCLI(output, channel)
}
