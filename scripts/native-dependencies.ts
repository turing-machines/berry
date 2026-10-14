import {spawnSync} from 'node:child_process'
import {preparePty} from '../components/computer/native-build.ts'
import {guardWorkload} from './workload.ts'
import {buildMacAudio, buildMacProcessObservation} from './macos-native.ts'

await guardWorkload()
if (process.platform === 'linux') {
  const npm = process.env.npm_execpath
  if (!npm) throw new Error('Use npm run native:prepare')
  const result = spawnSync(process.execPath, [npm, 'rebuild', 'node-pty', '--foreground-scripts'], {stdio: 'inherit', timeout: 180000})
  if (result.status !== 0) throw new Error('Native PTY preparation failed')
} else preparePty(process.cwd(), process.platform, process.arch)
if (process.platform === 'darwin') {
  buildMacAudio('components/audio/runtime/avfoundation')
  buildMacProcessObservation(`components/computer/runtime/darwin-${process.arch}/process-observation`)
}
console.log(`Prepared native dependencies for ${process.platform}/${process.arch}`)
