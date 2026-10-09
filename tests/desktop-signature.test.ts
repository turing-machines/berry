import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, writeFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {spawnSync} from 'node:child_process'

test('Windows release catalog detects changed manifests and unsigned candidates cannot pass publisher verification', {skip: process.platform !== 'win32'}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-signature-')), directory = join(root, 'candidate'), catalog = join(root, 'release.cat')
  t.after(() => rm(root, {recursive: true, force: true}))
  await mkdir(directory)
  const manifest = join(directory, '.berry-desktop-files.json')
  await writeFile(manifest, JSON.stringify({'Berry.exe': 'a'.repeat(64)}))
  await writeFile(join(directory, 'Berry.exe'), 'Unsigned controlled candidate')
  const script = fileURLToPath(new URL('../scripts/desktop-signature.ps1', import.meta.url))
  const run = (operation: string, extra: string[] = []) => spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script,
    '-Operation', operation, '-Directory', directory, '-Catalog', catalog, ...extra], {encoding: 'utf8', timeout: 30000})
  const created = run('catalog')
  assert.equal(created.status, 0, created.stderr)
  assert.notEqual(run('catalog').status, 0, 'A signed release catalog cannot be silently replaced')
  const absent = run('verify')
  assert.notEqual(absent.status, 0)
  assert.match(absent.stderr, /independently configured publisher/)
  const unsigned = run('verify', ['-Publisher', 'CN=Controlled publisher'])
  assert.notEqual(unsigned.status, 0)
  assert.match(unsigned.stderr, /trusted timestamped Authenticode signature/)
  await writeFile(manifest, JSON.stringify({'Berry.exe': 'b'.repeat(64)}))
  const modified = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    '$ErrorActionPreference="Stop"; Import-Module (Join-Path $PSHOME "Modules/Microsoft.PowerShell.Security/Microsoft.PowerShell.Security.psd1"); if ((Test-FileCatalog -Path $env:BERRY_TEST_MANIFEST -CatalogFilePath $env:BERRY_TEST_CATALOG) -eq "Valid") { exit 9 }; exit 0'],
  {encoding: 'utf8', timeout: 30000, env: {...process.env, BERRY_TEST_MANIFEST: manifest, BERRY_TEST_CATALOG: catalog}})
  assert.equal(modified.status, 0, modified.stderr)
})
