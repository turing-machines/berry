import {execFileSync} from 'node:child_process'
import {lstatSync, readdirSync, realpathSync, readFileSync, writeFileSync} from 'node:fs'
import {dirname, isAbsolute, join, relative, resolve, sep} from 'node:path'
import {fileURLToPath} from 'node:url'
import {fingerprint} from './build-cache.ts'

// App frameworks legitimately contain links. Keep their real destinations
// inside this package; the Windows differential installer has a different,
// deliberately link-free payload contract.
export function inspectMacPackage(app: string) {
  app = resolve(app)
  if (lstatSync(app).isSymbolicLink() || !app.endsWith('.app')) throw new Error('Select a regular macOS application bundle')
  const root = realpathSync(app), resources = join(root, 'Contents/Resources'), runtime = join(resources, 'runtime')
  const target = JSON.parse(readFileSync(join(runtime, 'target.json'), 'utf8')) as {platform: string; arch: string; node: string}
  if (target.platform !== 'darwin' || !['arm64', 'x64'].includes(target.arch)) throw new Error('The packaged runtime must target macOS')
  for (const [path, executable] of [
    ['Contents/MacOS/Berry', true], ['Contents/Info.plist', false], ['Contents/Resources/app.asar', false],
    ['Contents/Resources/runtime/node/bin/node', true],
    [`Contents/Resources/runtime/host/node_modules/node-pty/prebuilds/darwin-${target.arch}/spawn-helper`, true],
    [`Contents/Resources/runtime/host/node_modules/node-pty/prebuilds/darwin-${target.arch}/pty.node`, false],
    [`Contents/Resources/runtime/host/node_modules/@roamhq/wrtc-darwin-${target.arch}/wrtc.node`, false],
    ['Contents/Resources/runtime/host/components/audio/runtime/avfoundation', true],
    [`Contents/Resources/runtime/host/components/computer/runtime/darwin-${target.arch}/process-observation`, true],
  ] as const) {
    const stat = lstatSync(join(root, path))
    if (!stat.isFile() || stat.isSymbolicLink() || !stat.size || executable && !(stat.mode & 0o111))
      throw new Error('Missing or unusable macOS payload: ' + path)
  }
  let entries = 0
  const visit = (directory: string) => {
    for (const name of readdirSync(directory)) {
      if (++entries > 200000) throw new Error('macOS package exceeds its inspection bound')
      const file = join(directory, name), stat = lstatSync(file)
      if (stat.isSymbolicLink()) {
        const path = relative(root, realpathSync(file))
        if (path === '..' || path.startsWith('..' + sep) || isAbsolute(path)) throw new Error('macOS package link leaves its bundle')
      } else if (stat.isDirectory()) visit(file)
      else if (!stat.isFile()) throw new Error('macOS package contains a special file')
    }
  }
  visit(root)
  // Names, link targets, executable bits and bytes use the same maintained
  // fingerprint law as build reuse. The receipt stays outside the signed app.
  return {platform: 'darwin' as const, arch: target.arch, node: target.node,
    identity: 'sha256:' + fingerprint(root, ['.']), entries}
}

export function writeMacPackageReceipt(app: string, source: Readonly<{revision: string; input: string}>) {
  const receipt = {...inspectMacPackage(app), source}
  writeFileSync(join(dirname(app), 'berry-package.json'), JSON.stringify(receipt, null, 2) + '\n')
  return receipt
}

export function verifyMacPackage(app: string) {
  const observed = inspectMacPackage(app)
  const receipt = JSON.parse(readFileSync(join(dirname(app), 'berry-package.json'), 'utf8'))
  if (observed.identity !== receipt.identity || observed.arch !== receipt.arch || observed.node !== receipt.node)
    throw new Error('macOS package changed after the build receipt was written')
  return {...observed, source: receipt.source}
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 3) throw new Error('Usage: node scripts/macos-package.ts <Berry.app>')
  const app = resolve(process.argv[2]!)
  const receipt = verifyMacPackage(app)
  if (process.platform === 'darwin') execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app], {stdio: 'inherit', timeout: 30000})
  console.log(JSON.stringify(receipt))
}
