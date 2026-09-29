import {spawn, spawnSync} from 'node:child_process'
import {resolve} from 'node:path'

const windows = (path: string) => {
  if (process.platform === 'win32') return path
  const result = spawnSync('wslpath', ['-w', path], {encoding: 'utf8'})
  if (result.status !== 0) throw new Error('Installed desktop acceptance requires Windows or WSL')
  return result.stdout.trim()
}
const node = process.env.BERRY_WINDOWS_NODE ?? (process.platform === 'win32' ? 'C:\\Berry\\resources\\runtime\\node\\node.exe' : '/mnt/c/Berry/resources/runtime/node/node.exe')
const executable = process.env.BERRY_DESKTOP_EXECUTABLE ?? 'C:\\Berry\\Berry.exe'
const child = spawn(node, [windows(resolve('clients/app/scripts/development-product.mjs')), executable,
  windows(resolve('.env')), process.argv[2] ?? '5', process.env.BERRY_CLIENT_PORT ?? '17893',
  process.env.BERRY_SERVER_PORT ?? '0'], {stdio: 'inherit'})
process.exitCode = await new Promise<number>((done, fail) => {
  child.once('error', fail)
  child.once('exit', code => done(code ?? 1))
})
