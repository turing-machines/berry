import {createHash, randomUUID} from 'node:crypto'
import {readFileSync, mkdirSync, existsSync, renameSync, rmSync} from 'node:fs'
import {join, dirname} from 'node:path'
import {tmpdir} from 'node:os'
import {execFileSync} from 'node:child_process'
import {createRequire} from 'node:module'
import {deployDesktop} from '../../scripts/desktop-deploy.ts'

const [source, dependencyPackage] = process.argv.slice(2)
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const root = join(tmpdir(), 'berry-evaluations'), identity = hash(readFileSync(join(source, '.berry-desktop-files.json')))
mkdirSync(root, {recursive: true})
const destination = join(root, 'desktop', identity)
if (!existsSync(join(destination, '.berry-desktop-files.json'))) {
  const temporary = destination + '.' + randomUUID()
  try {
    deployDesktop(source, temporary)
    try {renameSync(temporary, destination)} catch (error) {if (!existsSync(destination)) throw error}
  } finally {rmSync(temporary, {recursive: true, force: true})}
}
if (hash(readFileSync(join(destination, '.berry-desktop-files.json'))) !== identity) throw new Error('Cached desktop receipt changed')
const code = new URL('job.cs', import.meta.url), codeHash = hash(readFileSync(code)), job = join(root, 'job-' + codeHash + '.exe')
if (!existsSync(job)) {
  const temporary = job + '.' + randomUUID() + '.exe'
  const quote = value => "'" + value.replaceAll("'", "''") + "'"
  const {fileURLToPath} = await import('node:url')
  const script = `Add-Type -Path ${quote(fileURLToPath(code))} -OutputAssembly ${quote(temporary)} -OutputType ConsoleApplication -ErrorAction Stop`
  try {
    execFileSync(join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {stdio: 'pipe'})
    try {renameSync(temporary, job)} catch (error) {if (!existsSync(job)) throw error}
  } finally {rmSync(temporary, {force: true})}
}
const require = createRequire(dependencyPackage), playwright = require.resolve('@playwright/test')
const version = JSON.parse(readFileSync(join(dirname(playwright), 'package.json'))).version
console.log(JSON.stringify({identity, executable: join(destination, 'Berry.exe'), node: join(destination, 'resources/runtime/node/node.exe'), job, root, playwright, playwrightVersion: version}))
