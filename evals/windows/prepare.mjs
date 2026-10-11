import {createHash, randomUUID} from 'node:crypto'
import {readFileSync, mkdirSync, existsSync, renameSync, rmSync, readdirSync, linkSync, writeFileSync, statSync, utimesSync} from 'node:fs'
import {join, dirname} from 'node:path'
import {tmpdir} from 'node:os'
import {execFileSync} from 'node:child_process'
import {createRequire} from 'node:module'
import {deployDesktop} from '../../scripts/desktop-deploy.ts'

const [source, dependencyPackage] = process.argv.slice(2)
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
let capabilities
try {capabilities = JSON.parse(readFileSync(join(source, '.berry-desktop-capabilities.json'), 'utf8'))}
catch {throw new Error('Desktop lacks the isolated-profile contract; rebuild with npm run desktop:build -- win32 x64')}
if (capabilities.isolatedProfiles !== true) throw new Error('Desktop must support isolated profiles without OS registration; rebuild with npm run desktop:build -- win32 x64')
const root = join(tmpdir(), 'berry-evaluations'), identity = hash(readFileSync(join(source, '.berry-desktop-files.json')))
const files = JSON.parse(readFileSync(join(source, '.berry-desktop-files.json'), 'utf8'))
if (files['.berry-desktop-capabilities.json'] !== hash(readFileSync(join(source, '.berry-desktop-capabilities.json')))) throw new Error('Desktop capabilities are not pinned by the build manifest')
mkdirSync(root, {recursive: true})
const destination = join(root, 'desktop', identity)
if (!existsSync(join(destination, '.berry-desktop-files.json'))) {
  const temporary = destination + '.' + randomUUID()
  try {
    // Reuse immutable files from a completed cache. Only changed build bytes
    // cross the WSL/Windows boundary; hard links never seed mutable profiles.
    const builds = join(root, 'desktop')
    const candidates = existsSync(builds) ? readdirSync(builds).filter(name => /^[a-f0-9]{64}$/.test(name)
      && existsSync(join(builds, name, '.berry-desktop-files.json')))
      .sort((a, b) => statSync(join(builds, b)).mtimeMs - statSync(join(builds, a)).mtimeMs).slice(0, 32) : []
    const previous = candidates.map(name => {
      const old = JSON.parse(readFileSync(join(builds, name, '.berry-desktop-files.json'), 'utf8'))
      return {name, matches: Object.entries(files).filter(([file, digest]) => old[file] === digest).length}
    }).sort((a, b) => b.matches - a.matches)[0]?.name
    if (previous) {
      const from = join(builds, previous), old = JSON.parse(readFileSync(join(from, '.berry-desktop-files.json'), 'utf8')), reused = {}
      for (const [file, value] of Object.entries(files)) {
        if (old[file] !== value) continue
        // Both manifests originate in deployDesktop; still reject escaped paths.
        if (file.includes('\\') || file.includes(':') || file.split('/').some(part => !part || part === '.' || part === '..')) throw new Error('Invalid cached desktop path')
        const target = join(temporary, file)
        mkdirSync(dirname(target), {recursive: true})
        linkSync(join(from, file), target); reused[file] = value
      }
      mkdirSync(temporary, {recursive: true})
      writeFileSync(join(temporary, '.berry-desktop-files.json'), JSON.stringify(reused))
    }
    deployDesktop(source, temporary)
    try {renameSync(temporary, destination)} catch (error) {if (!existsSync(destination)) throw error}
  } finally {rmSync(temporary, {recursive: true, force: true})}
}
if (hash(readFileSync(join(destination, '.berry-desktop-files.json'))) !== identity) throw new Error('Cached desktop receipt changed')
// Retention follows use, so an old artifact selected for a queued trial is fresh.
utimesSync(destination, new Date(), new Date())
const code = new URL('job.cs', import.meta.url), policyCode = new URL('../host/HostPolicy.cs', import.meta.url), codeHash = hash(Buffer.concat([readFileSync(code), readFileSync(policyCode)])), job = join(root, 'job-' + codeHash + '.exe')
if (!existsSync(job)) {
  const temporary = job + '.' + randomUUID() + '.exe'
  const quote = value => "'" + value.replaceAll("'", "''") + "'"
  const {fileURLToPath} = await import('node:url')
  const script = `Add-Type -Path ${quote(fileURLToPath(code))},${quote(fileURLToPath(policyCode))} -ReferencedAssemblies 'System.dll','System.Web.Extensions.dll' -OutputAssembly ${quote(temporary)} -OutputType ConsoleApplication -ErrorAction Stop`
  try {
    execFileSync(join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {stdio: 'pipe', windowsHide: true})
    try {renameSync(temporary, job)} catch (error) {if (!existsSync(job)) throw error}
  } finally {rmSync(temporary, {force: true})}
}
const require = createRequire(dependencyPackage), playwright = require.resolve('@playwright/test')
const version = JSON.parse(readFileSync(join(dirname(playwright), 'package.json'))).version
console.log(JSON.stringify({identity, executable: join(destination, 'Berry.exe'), node: join(destination, 'resources/runtime/node/node.exe'), job, root, playwright, playwrightVersion: version}))
