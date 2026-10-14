import {spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {createReadStream, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync} from 'node:fs'
import {isAbsolute, join, relative, resolve, sep} from 'node:path'
import {fileURLToPath} from 'node:url'
import {guardWorkload} from './workload.ts'
import {inspectMacPackage, verifyMacPackage, writeMacPackageReceipt} from './macos-package.ts'
import {macPath} from './desktop-macos-update.ts'

export function macReleaseOptions(args: readonly string[]) {
  const options: Record<string, string> = {}
  for (let index = 0; index < args.length; index += 2) {
    const key = args[index], value = args[index + 1]
    if (!key || !['--source', '--output', '--identity', '--team', '--keychain-profile'].includes(key) || options[key]
      || !value || value.startsWith('--') || value.length > 4096 || /[\0\r\n]/.test(value))
      throw new Error('Usage: npm run desktop:release:macos -- --source <Berry.app> --output <new-directory> --identity <Developer ID Application certificate name> --team <Team ID> --keychain-profile <stored notarytool profile>')
    options[key] = value
  }
  const source = options['--source'], output = options['--output'], identity = options['--identity'], team = options['--team'], profile = options['--keychain-profile']
  if (!source || !output || !identity || !team || !profile || !/^[A-Z0-9]{10}$/.test(team)
    || !identity.startsWith('Developer ID Application: ') || !identity.endsWith(' (' + team + ')'))
    throw new Error('Release requires an explicit Developer ID Application identity, matching Team ID and stored notarization profile')
  return {source, output, identity, team, profile}
}

export function verifyMacPublisher(display: string, team: string): void {
  if (display.split('\n').filter(line => line === 'TeamIdentifier=' + team).length !== 1
    || !display.split('\n').some(line => line.startsWith('Authority=Developer ID Application: ') && line.endsWith(' (' + team + ')'))
    || !/^CodeDirectory .*flags=.*\bruntime\b/m.test(display) || !/^Timestamp=.+/m.test(display))
    throw new Error('The signed application must have the selected Developer ID team, Hardened Runtime and a secure timestamp')
}

// Promotion signs a new copy of a frozen native build. Explicit execution sends
// that copy to Apple's notary service using an existing Keychain profile. There
// is no automatic submission retry: an uncertain remote outcome needs its log/ID.
export async function releaseMacDesktop(args: readonly string[]) {
  if (process.platform !== 'darwin') throw new Error('macOS release preparation requires a native Mac')
  const options = macReleaseOptions(args), source = realpathSync(options.source), output = macPath(options.output)
  if (lstatSync(resolve(options.source)).isSymbolicLink() || existsSync(output)) throw new Error('Select a regular source bundle and a new release directory')
  const path = relative(source, output)
  if (!path || !(path === '..' || path.startsWith('..' + sep) || isAbsolute(path))) throw new Error('Release output must remain outside its source bundle')
  const original = verifyMacPackage(source)
  if (original.arch !== process.arch) throw new Error('Release and exercise the native macOS architecture')
  mkdirSync(output, {recursive: true, mode: 0o700})
  let status = 'preparing'
  const app = join(output, 'Berry.app')
  const run = (name: string, command: string, args: string[], timeout = 60000) => {
    const result = spawnSync(command, args, {encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, timeout})
    writeFileSync(join(output, name + '.stdout.log'), result.stdout ?? '', {mode: 0o600})
    writeFileSync(join(output, name + '.stderr.log'), result.stderr ?? '', {mode: 0o600})
    if (result.error || result.status !== 0) throw new Error(name + ' failed; inspect retained release logs. ' + (result.error?.message ?? result.signal ?? result.status))
    return {stdout: result.stdout, stderr: result.stderr}
  }
  try {
    run('source-signature', '/usr/bin/codesign', ['--verify', '--deep', '--strict', source])
    run('copy', '/usr/bin/ditto', ['--rsrc', '--extattr', source, app], 600000)
    if (inspectMacPackage(app).identity !== original.identity) throw new Error('The native build changed while making its signing copy')
    const signing = join(output, 'signing-options.json'), entitlements = resolve('clients/desktop/entitlements.mac.plist')
    writeFileSync(signing, JSON.stringify({app, platform: 'darwin', identity: options.identity, identityValidation: true,
      type: 'distribution', hardenedRuntime: true, preAutoEntitlements: false, entitlements, entitlementsInherit: entitlements,
      version: JSON.parse(readFileSync('clients/desktop/package.json', 'utf8')).devDependencies.electron}), {mode: 0o600})
    status = 'signing'
    run('sign', process.execPath, ['clients/desktop/build/sign.mjs', signing], 600000)
    run('signed-verification', '/usr/bin/codesign', ['--verify', '--deep', '--strict', app])
    const display = run('publisher', '/usr/bin/codesign', ['--display', '--verbose=4', app]).stderr
    verifyMacPublisher(display, options.team)
    const submission = join(output, 'submission.zip')
    run('submission-archive', '/usr/bin/ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', app, submission], 600000)
    status = 'notarization-outcome-unconfirmed'
    const submitted = run('notarization', '/usr/bin/xcrun', ['notarytool', 'submit', submission, '--keychain-profile', options.profile,
      '--output-format', 'json', '--wait', '--timeout', '20m'], 1260000)
    const acceptance = JSON.parse(submitted.stdout) as {id?: unknown; status?: unknown}
    if (acceptance.status !== 'Accepted' || typeof acceptance.id !== 'string' || !/^[a-f0-9-]{36}$/i.test(acceptance.id))
      throw new Error('Apple has not confirmed acceptance; preserve the submission response and reconcile its ID before any retry')
    status = 'accepted'
    run('staple', '/usr/bin/xcrun', ['stapler', 'staple', app], 120000)
    run('staple-validation', '/usr/bin/xcrun', ['stapler', 'validate', app])
    run('final-signature', '/usr/bin/codesign', ['--verify', '--deep', '--strict', app])
    run('gatekeeper', '/usr/sbin/spctl', ['--assess', '--type', 'execute', '--verbose=4', app], 120000)
    const artifact = writeMacPackageReceipt(app, original.source)
    status = 'native-witness'
    run('packaged-witness', process.execPath, ['scripts/macos-smoke.mjs', app], 180000)
    run('installation-witness', process.execPath, ['scripts/macos-install-smoke.mjs', app], 540000)
    const archive = join(output, 'Berry.zip')
    run('final-archive', '/usr/bin/ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', app, archive], 600000)
    if (verifyMacPackage(source).identity !== original.identity || verifyMacPackage(app).identity !== artifact.identity)
      throw new Error('Source or signed artifact changed during release qualification')
    const digest = createHash('sha256')
    for await (const bytes of createReadStream(archive)) digest.update(bytes)
    const receipt = {source: original.identity, artifact, team: options.team, submissionId: acceptance.id,
      archive: {file: 'Berry.zip', sha256: digest.digest('hex')}}
    writeFileSync(join(output, 'release.json'), JSON.stringify(receipt, null, 2) + '\n', {mode: 0o600})
    status = 'passed'
    return receipt
  } finally {
    writeFileSync(join(output, 'status.json'), JSON.stringify({status, source: original.identity}) + '\n', {mode: 0o600})
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await guardWorkload()
  console.log(JSON.stringify(await releaseMacDesktop(process.argv.slice(2))))
}
