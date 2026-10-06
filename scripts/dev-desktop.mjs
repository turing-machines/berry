import {spawn} from 'node:child_process'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'

const config = JSON.parse(readFileSync(process.argv[2], 'utf8'))
const environment = Object.fromEntries(['PATH', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'PATHEXT', 'COMSPEC']
  .flatMap(key => process.env[key] ? [[key, process.env[key]]] : []))
const child = spawn(config.executable, [`--user-data-dir=${config.profile}`, '--client-port=0'], {stdio: 'inherit',
  env: {...environment, USERPROFILE: config.profile, HOME: config.profile, APPDATA: join(config.profile, 'roaming'),
    LOCALAPPDATA: join(config.profile, 'local'), BERRY_SERVER_PORT: '0', BERRY_MACHINE_CONFIG: config.assembly}})
child.once('error', error => {console.error(error.message); process.exitCode = 1})
child.once('exit', code => {process.exitCode = code ?? 1})
