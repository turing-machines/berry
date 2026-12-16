import {readFile} from 'node:fs/promises'
import {createRequire} from 'node:module'
import {dirname, join} from 'node:path'
import {parse} from 'smol-toml'
import {pythonExecutable} from '../adapters/runners/python.ts'
import {executable} from '../adapters/process/executable.ts'
import type {SandboxConfiguration} from '../adapters/sandbox/contract.ts'
import {DockerSandboxResource} from '../adapters/sandbox/resource.ts'
import {systemEnvironment} from '../adapters/secrets/environment.ts'

export type Language = 'javascript' | 'python'

export function localSandbox(template: SandboxConfiguration | undefined, workspace: string) {
  if (template) return new DockerSandboxResource('sandbox', template, {workspace,
    environment: systemEnvironment(process.env, ['HOME', 'USERPROFILE', 'DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG'])})
}

export async function localToolchain(language: Language) {
  const js = language === 'javascript'
  const bin = dirname(process.execPath)
  const npm = js ? createRequire(import.meta.url).resolve('npm/package.json', {paths: [bin, join(bin, '../lib')]}) : undefined
  const installer = npm ? join(dirname(npm), 'bin/npm-cli.js') : executable('uv')
  if (!installer) throw new Error('Building locked Python dependencies requires uv on PATH')
  const version = npm ? JSON.parse(await readFile(npm, 'utf8')).version
    : (parse(await readFile(new URL('../mise.toml', import.meta.url), 'utf8')).tools as {uv: string}).uv
  return {language, installer, version, command: js ? process.execPath : pythonExecutable()}
}
