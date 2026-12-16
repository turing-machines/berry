import {preparePty} from '../adapters/computer/native-build.ts'
import {guardWorkload} from './workload.ts'
import {buildMacAudio, buildMacProcessObservation} from './macos-native.ts'
import {macProcessObserver} from '../adapters/computer/process-observation.ts'
import {readFileSync} from 'node:fs'
import {cachedBuild, hash} from './build-cache.ts'
import {fingerprint} from './file-fingerprint.ts'

await guardWorkload()
if (process.platform === 'linux') await cachedBuild({name: 'native-pty',
  inputs: digest => hash(readFileSync(new URL(import.meta.url))) + hash(readFileSync(new URL('../adapters/computer/native-build.ts', import.meta.url)))
    + fingerprint(process.cwd(), ['node_modules/node-pty', 'node_modules/node-addon-api'], path => /node-pty\/(?:build|node-addon-api)(?:\/|$)/.test(path), digest)
    + JSON.stringify(['CC', 'CXX', 'CFLAGS', 'CXXFLAGS', 'CPPFLAGS', 'LDFLAGS', 'AR'].map(name => process.env[name])),
  outputs: () => ['node_modules/node-pty/build/Release/pty.node'],
  build: () => preparePty(process.cwd(), process.platform, process.arch),
})
else preparePty(process.cwd(), process.platform, process.arch)
if (process.platform === 'darwin') {
  buildMacAudio('adapters/audio/runtime/avfoundation')
  buildMacProcessObservation(macProcessObserver('.'))
}
console.log(`Prepared native dependencies for ${process.platform}/${process.arch}`)
