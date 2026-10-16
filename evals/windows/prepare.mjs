import {createHash, randomUUID} from 'node:crypto'
import {readFileSync, mkdirSync, existsSync, renameSync, rmSync} from 'node:fs'
import {join, dirname} from 'node:path'
import {tmpdir} from 'node:os'
import {execFileSync} from 'node:child_process'
import {createRequire} from 'node:module'

// The build was staged on this Windows filesystem in one stream
// (evals/windows/platform.ts); this reads it locally and names its runtime.
const [destination, dependencyPackage] = process.argv.slice(2)
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
let capabilities
try {capabilities = JSON.parse(readFileSync(join(destination, '.berry-desktop-capabilities.json'), 'utf8'))}
catch {throw new Error('Desktop lacks the isolated-profile contract; rebuild with npm run desktop:build -- win32 x64')}
if (capabilities.isolatedProfiles !== true) throw new Error('Desktop must support isolated profiles without OS registration; rebuild with npm run desktop:build -- win32 x64')
const root = join(tmpdir(), 'berry-evaluations')
const manifest = readFileSync(join(destination, '.berry-desktop-files.json')), identity = hash(manifest)
if (JSON.parse(manifest.toString('utf8'))['.berry-desktop-capabilities.json'] !== hash(readFileSync(join(destination, '.berry-desktop-capabilities.json'))))
  throw new Error('Desktop capabilities are not pinned by the build manifest')
mkdirSync(root, {recursive: true})
const installedReceipt = join(process.env.LOCALAPPDATA ?? join(process.env.USERPROFILE, 'AppData/Local'), 'BerryDiagnostics/workloads/windows-job.json')
const installed = existsSync(installedReceipt) ? JSON.parse(readFileSync(installedReceipt, 'utf8')) : undefined
if (installed && (installed.protocol !== 'berry-workload-job/v1' || hash(readFileSync(installed.executable)) !== installed.sha256))
  throw new Error('Installed Windows workload helper differs from its delivery receipt')
const code = new URL('job.cs', import.meta.url), policyCode = new URL('../host/HostPolicy.cs', import.meta.url)
const job = installed?.executable ?? join(root, 'job-' + hash(Buffer.concat([readFileSync(code), readFileSync(policyCode)])) + '.exe')
if (!installed && !existsSync(job)) {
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
