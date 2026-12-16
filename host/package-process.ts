// Entrypoint inside a placement's isolated language worker. Dependency builds
// and the selected interpreter share this worker's filesystem and lifetime.
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import type {ProcessCommand} from '../adapters/runners/protocol.ts'
import {JsRunner} from '../adapters/runners/js.ts'
import {PythonRunner} from '../adapters/runners/python.ts'
import {systemEnvironment} from '../adapters/secrets/environment.ts'
import {PackageEnvironment} from './package-env.ts'

const [language, rootDir] = process.argv.slice(2)
if (!rootDir || (language !== 'js' && language !== 'python')) throw new Error('Expected a language and package directory')
const env = await new PackageEnvironment(join(tmpdir(), 'dependencies')).prepare({
  ref: {kind: 'digest', sha256: 'sha256:' + rootDir.split('/').at(-1)}, rootDir, manifest: {},
})
const command: ProcessCommand = language === 'js' ? (await new JsRunner().command(rootDir, env)).command : new PythonRunner().command(rootDir, env)
process.chdir(rootDir)
if (!process.execve) throw new Error('The hosted worker requires execve')
process.execve(command.command, [command.command, ...command.args], {...systemEnvironment(), ...command.env} as Record<string, string>)
