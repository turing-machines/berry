import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync, rmSync, symlinkSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname, join} from 'node:path'
import {inspectMacPackage, writeMacPackageReceipt, verifyMacPackage} from '../scripts/macos-package.ts'

test('macOS package evidence includes native executable permissions, bytes and internal framework links', {skip: process.platform === 'win32'}, async t => {
  const root = mkdtempSync(join(tmpdir(), 'berry-macos-package-')), app = join(root, 'Berry.app')
  t.after(() => rmSync(root, {recursive: true, force: true}))
  const files = [
    'Contents/MacOS/Berry', 'Contents/Info.plist', 'Contents/Resources/app.asar', 'Contents/Resources/runtime/node/bin/node',
    'Contents/Resources/runtime/host/node_modules/node-pty/prebuilds/darwin-arm64/spawn-helper',
    'Contents/Resources/runtime/host/node_modules/node-pty/prebuilds/darwin-arm64/pty.node',
    'Contents/Resources/runtime/host/node_modules/@roamhq/wrtc-darwin-arm64/wrtc.node',
    'Contents/Resources/runtime/host/components/audio/runtime/avfoundation',
    'Contents/Resources/runtime/host/components/computer/runtime/darwin-arm64/process-observation',
    'Contents/Frameworks/Example.framework/Versions/A/Example',
  ]
  for (const file of files) {
    mkdirSync(dirname(join(app, file)), {recursive: true})
    writeFileSync(join(app, file), 'Controlled package fixture', {mode: 0o755})
  }
  writeFileSync(join(app, 'Contents/Resources/runtime/target.json'), JSON.stringify({platform: 'darwin', arch: 'arm64', node: '24.21.0'}))
  const framework = join(app, 'Contents/Frameworks/Example.framework')
  symlinkSync('A', join(framework, 'Versions/Current'))
  symlinkSync('Versions/Current/Example', join(framework, 'Example'))
  const receipt = writeMacPackageReceipt(app, {revision: 'fixture', input: 'controlled input'})
  assert.equal(verifyMacPackage(app).identity, receipt.identity)
  const executable = join(app, 'Contents/MacOS/Berry')
  chmodSync(executable, 0o644)
  assert.throws(() => verifyMacPackage(app), /unusable macOS payload/)
  chmodSync(executable, 0o755)
  const original = readFileSync(executable)
  writeFileSync(executable, 'Tampered package fixture')
  assert.throws(() => verifyMacPackage(app), /changed/)
  writeFileSync(executable, original)
  assert.equal(verifyMacPackage(app).identity, receipt.identity)
  symlinkSync(root, join(app, 'outside'))
  assert.throws(() => inspectMacPackage(app), /leaves its bundle/)
})

test('macOS application menu retains native editing, window and quit roles', async () => {
  const {installApplicationMenu} = await import(new URL('../clients/desktop/menu.mjs', import.meta.url).href)
  const menus: {role?: string; label?: string; submenu?: {click: () => void}[]}[][] = []
  let opened = false
  const Menu = {buildFromTemplate: (value: typeof menus[number]) => value, setApplicationMenu: (value: typeof menus[number]) => {menus.push(value)}}
  installApplicationMenu(Menu, 'linux', () => {})
  assert.equal(menus.length, 0)
  installApplicationMenu(Menu, 'darwin', () => {opened = true})
  const template = menus[0]!
  assert.ok(template.some(item => item.role === 'editMenu'))
  assert.ok(template.some(item => item.role === 'appMenu'))
  assert.ok(template.some(item => item.role === 'windowMenu'))
  const open = template.find(item => item.label === 'File')!.submenu![0]!
  open.click()
  assert.equal(opened, true)
})
