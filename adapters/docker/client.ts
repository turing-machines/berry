import {execFile} from 'node:child_process'
import {address} from '../../machine/memory/value.ts'

export class DockerFailure extends Error {
  readonly absent: boolean
  constructor(operation: string, code: string, stderr: string) {
    super('Docker ' + operation + ' failed: ' + code)
    this.absent = /No such (?:container|object|image):/i.test(stderr)
  }
}

// The vendor CLI owns Docker wire compatibility. Callers choose lifecycle and
// interpret only the fields they requested; arbitrary stderr is never public.
export class DockerClient {
  readonly version: string
  readonly #environment: Readonly<Record<string, string>>
  constructor(environment: Readonly<Record<string, string>>) {
    this.#environment = Object.freeze({...environment})
    this.version = address({implementation: 'docker-cli-v1', environment})
  }
  run(args: readonly string[], signal?: AbortSignal, timeout = 15000): Promise<string> {
    return new Promise((resolve, reject) => {
      execFile('docker', [...args], {env: this.#environment, timeout, signal, maxBuffer: 1048576, windowsHide: true}, (error, stdout, stderr) => {
        if (!error) resolve(stdout)
        else reject(new DockerFailure(args[0] ?? 'request', error.killed ? 'deadline or cancellation' : String(error.code ?? 'unknown'), stderr))
      })
    })
  }
  async local(signal?: AbortSignal): Promise<void> {
    const environment = this.#environment
    const endpoint = !environment.DOCKER_CONTEXT && environment.DOCKER_HOST ? environment.DOCKER_HOST
      : JSON.parse(await this.run(['context', 'inspect', ...(environment.DOCKER_CONTEXT ? [environment.DOCKER_CONTEXT] : []), '--format', '{{json .Endpoints.docker.Host}}'], signal)) as string
    if (typeof endpoint !== 'string' || !/^(unix:\/\/\/|npipe:\/\/)/.test(endpoint)) throw new Error('Docker requires an explicitly configured local endpoint')
  }
  async remove(id: string): Promise<void> {
    try {await this.run(['container', 'rm', '--force', id])}
    catch (error) {if (!(error instanceof DockerFailure) || !error.absent) throw error}
  }
}
