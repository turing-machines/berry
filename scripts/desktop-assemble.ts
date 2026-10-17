import {constants, cpSync, readdirSync} from 'node:fs'
import {mkdir, mkdtemp, rename, rm, lstat, writeFile} from 'node:fs/promises'
import {dirname, join, resolve, sep} from 'node:path'
import {writeDesktopManifest} from './desktop-deploy.ts'
import {createRequire} from 'node:module'
import {fingerprint, sourceOnly, buildEnvironment} from './build-cache.ts'
import {desktopSources} from '../clients/desktop/sources.ts'

// The shell consumes renderer and host sources, not the separately copied backend.
export function desktopShellFingerprint(root: string): string {
  const sdk = createRequire(resolve(root, 'clients/desktop/package.json')).resolve('@berry/cloud-client/machines')
  return fingerprint(root, ['clients/desktop', 'clients/shared', 'scripts/desktop-build.ts'], sourceOnly)
    + fingerprint(root, Object.values(desktopSources)) + fingerprint(dirname(sdk), readdirSync(dirname(sdk)).filter(file => file.endsWith('.js')).sort())
    + fingerprint(root, ['clients/app/dist', 'clients/app/assets/icon.png', 'clients/desktop/node_modules/.package-lock.json']) + buildEnvironment()
}

// This is the unsigned Windows distribution boundary. Signed platforms keep
// Electron Builder's complete resource/signing transaction.
export async function assembleDesktop(shell: string, runtime: string, destination: string): Promise<void> {
  const paths = [shell, runtime, destination].map(path => resolve(path))
  if (paths.some((path, index) => paths.some((other, at) => at !== index && (path === other || path.startsWith(other + sep)))))
    throw new Error('Desktop assembly paths must be separate')
  for (const path of [shell, runtime, join(shell, 'Berry.exe'), join(shell, 'resources/app.asar'), join(runtime, 'target.json')]) {
    if ((await lstat(path)).isSymbolicLink()) throw new Error('Desktop assembly inputs cannot be symbolic links')
  }
  const alreadyBundled = await lstat(join(shell, 'resources/runtime')).catch(error => {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  })
  if (alreadyBundled) throw new Error('Desktop shell must not contain a backend runtime')
  await mkdir(dirname(destination), {recursive: true})
  const candidate = await mkdtemp(join(dirname(destination), '.berry-assembly-'))
  try {
    const copy = {recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE}
    cpSync(shell, candidate, copy)
    cpSync(runtime, join(candidate, 'resources/runtime'), copy)
    await writeFile(join(candidate, '.berry-desktop-capabilities.json'), JSON.stringify({isolatedProfiles: true}))
    writeDesktopManifest(candidate)
    await rm(destination, {recursive: true, force: true})
    await rename(candidate, destination)
  } finally {await rm(candidate, {recursive: true, force: true})}
}
