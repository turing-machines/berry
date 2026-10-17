import {execFile} from 'node:child_process'
import {address} from '../../machine/memory/value.ts'

export class DockerFailure extends Error {
  readonly absent: boolean
  constructor(operation: string, code: string, stderr: string) {
    super('Docker ' + operation + ' failed: ' + code)
    this.absent = /No such (?:container|object|image):/i.test(stderr)
  }
}

// What names a Docker client: the variables that select its daemon and the
// home of its configuration, where the current context lives. The search path
// that finds the executable is not, so installing software or launching the
// app another way never re-identifies the containers and sandboxes it runs.
export function dockerSelection(environment: Readonly<Record<string, string>>): Readonly<Record<string, string>> {
  return Object.fromEntries(Object.entries(environment).filter(([name]) => name.startsWith('DOCKER_') || name === 'HOME' || name === 'USERPROFILE'))
}

// The vendor CLI owns Docker wire compatibility. Callers choose lifecycle and
// interpret only the fields they requested; arbitrary stderr is never public.
export class DockerClient {
  readonly version: string
  // The identity before it stopped naming the whole environment, reproduced
  // from the current one; only records accepted under it carry it.
  readonly predecessor: string
  readonly #environment: Readonly<Record<string, string>>
  #selected: Readonly<Record<string, string>> | undefined
  #opening: Promise<void> | undefined
  constructor(environment: Readonly<Record<string, string>>, endpoint?: string) {
    this.#environment = Object.freeze({...environment})
    this.version = address({implementation: 'docker-cli-v2', selection: dockerSelection(environment)})
    this.predecessor = address({implementation: 'docker-cli-v1', environment})
    if (endpoint !== undefined) this.#select(endpoint)
  }
  // Preserve the selected route across commands, including an attached CLI in
  // a separate process. A context name is mutable and is not a daemon identity.
  get endpoint(): string {
    if (!this.#selected) throw new Error('Docker endpoint has not been selected')
    return this.#selected.DOCKER_HOST!
  }
  get launchEnvironment(): Readonly<Record<string, string>> {
    if (!this.#selected) throw new Error('Docker endpoint has not been selected')
    return this.#selected
  }
  async run(args: readonly string[], signal?: AbortSignal, timeout = 15000): Promise<string> {
    await this.local(signal)
    return this.#run(args, this.launchEnvironment, signal, timeout)
  }
  #run(args: readonly string[], environment: Readonly<Record<string, string>>, signal?: AbortSignal, timeout = 15000): Promise<string> {
    return new Promise((resolve, reject) => {
      execFile('docker', [...args], {env: environment, timeout, signal, maxBuffer: 1048576, windowsHide: true}, (error, stdout, stderr) => {
        if (!error) resolve(stdout)
        else reject(new DockerFailure(args[0] ?? 'request', error.killed ? 'deadline or cancellation' : String(error.code ?? 'unknown'), stderr))
      })
    })
  }
  async local(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted()
    if (!this.#selected) await (this.#opening ??= (async () => {
      const environment = this.#environment
      const endpoint = !environment.DOCKER_CONTEXT && environment.DOCKER_HOST ? environment.DOCKER_HOST
        : JSON.parse(await this.#run(['context', 'inspect', ...(environment.DOCKER_CONTEXT ? [environment.DOCKER_CONTEXT] : []), '--format', '{{json .Endpoints.docker.Host}}'], environment, signal)) as string
      this.#select(endpoint)
    })())
    signal?.throwIfAborted()
  }
  #select(endpoint: string): void {
    if (typeof endpoint !== 'string' || !/^(unix:\/\/\/.+|npipe:\/\/.+)$/.test(endpoint) || /[\r\n\0]/.test(endpoint)) throw new Error('Docker requires an explicitly configured local endpoint')
    const {DOCKER_CONTEXT: _context, ...environment} = this.#environment
    this.#selected = Object.freeze({...environment, DOCKER_HOST: endpoint})
  }
  async remove(id: string): Promise<void> {
    try {await this.run(['container', 'rm', '--force', id])}
    catch (error) {if (!(error instanceof DockerFailure) || !error.absent) throw error}
  }
}
