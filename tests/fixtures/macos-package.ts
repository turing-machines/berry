import {mkdirSync, writeFileSync} from 'node:fs'
import {dirname, join} from 'node:path'
import {writeMacPackageReceipt} from '../../scripts/macos-package.ts'

// Structural package fixture only. Its binaries are never executed and its
// controlled compatibility reader does not certify real retained Tool bindings.
export function macPackage(directory: string, version = 'fixture') {
  const app = join(directory, 'Berry.app'), arch = process.arch
  const files = [
    'Contents/MacOS/Berry', 'Contents/Info.plist', 'Contents/Resources/app.asar', 'Contents/Resources/runtime/node/bin/node',
    `Contents/Resources/runtime/host/node_modules/node-pty/prebuilds/darwin-${arch}/spawn-helper`,
    `Contents/Resources/runtime/host/node_modules/node-pty/prebuilds/darwin-${arch}/pty.node`,
    `Contents/Resources/runtime/host/node_modules/@roamhq/wrtc-darwin-${arch}/wrtc.node`,
    'Contents/Resources/runtime/host/components/audio/runtime/avfoundation',
    `Contents/Resources/runtime/host/components/computer/runtime/darwin-${arch}/process-observation`,
  ]
  for (const file of files) {
    mkdirSync(dirname(join(app, file)), {recursive: true})
    writeFileSync(join(app, file), 'Controlled package ' + version, {mode: 0o755})
  }
  const runtime = join(app, 'Contents/Resources/runtime')
  writeFileSync(join(runtime, 'target.json'), JSON.stringify({platform: 'darwin', arch, node: '24.21.0'}))
  writeFileSync(join(runtime, 'host/package.json'), JSON.stringify({type: 'module'}))
  mkdirSync(join(runtime, 'host/composition'), {recursive: true})
  writeFileSync(join(runtime, 'host/composition/runtime-compatibility.ts'), `
import {DatabaseSync} from 'node:sqlite'
export class RuntimeCompatibility {
  static async open(state) {
    const database = new DatabaseSync(state, {readOnly: true, allowExtension: false})
    return {inspect(candidate) {
      return {candidate, commits: database.prepare('SELECT count(*) AS count FROM commits').get().count}
    }, async close() {database.close()}}
  }
}
`)
  return {app, receipt: writeMacPackageReceipt(app, {revision: version, input: 'controlled structural fixture'})}
}
