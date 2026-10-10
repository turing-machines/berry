import assert from 'node:assert/strict'
import {execFile, spawn} from 'node:child_process'
import {promisify} from 'node:util'
import {join} from 'node:path'

/** Prepare only the trial's fresh browser profile. The journey still reaches
 * it through Electron shell.openExternal and the real Windows URL association. */
export async function systemBrowser(profile: string, ready: string) {
  assert.equal(process.platform, 'win32')
  const exec = promisify(execFile)
  const powershell = join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe')
  const selected = await exec(powershell, ['-NoProfile', '-NonInteractive', '-Command',
    "Get-ItemPropertyValue 'HKCU:\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\http\\UserChoice' -Name ProgId"], {timeout: 10000})
  assert.equal(selected.stdout.trim(), 'ChromeHTML', 'This physical handoff witness qualifies the installed default Chrome browser')
  const association = await exec('reg.exe', ['query', 'HKCR\\ChromeHTML\\shell\\open\\command', '/ve'], {timeout: 10000})
  const executable = /REG_SZ\s+"([^"]+\\chrome\.exe)"/i.exec(association.stdout)?.[1]
  assert.ok(executable, 'The original URL association must name Chrome')
  const child = spawn(executable, ['--user-data-dir=' + join(profile, 'local/Google/Chrome/User Data'),
    '--no-first-run', '--no-default-browser-check', '--disable-background-networking', ready], {
    stdio: 'ignore',
    env: {...Object.fromEntries(['PATH', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'PATHEXT', 'COMSPEC'].flatMap(key => process.env[key] ? [[key, process.env[key]!]] : [])),
      USERPROFILE: profile, HOME: profile, APPDATA: join(profile, 'roaming'), LOCALAPPDATA: join(profile, 'local')},
  })
  const done = new Promise<Error | undefined>(resolve => {child.once('error', resolve); child.once('exit', () => resolve(undefined))})
  return {executable, close: async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill()
    const error = await done; if (error) throw error
  }}
}
