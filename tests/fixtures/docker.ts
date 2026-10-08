import assert from 'node:assert/strict'
import {DockerClient, DockerFailure} from '../../adapters/docker/client.ts'

export class ControlledDocker extends DockerClient {
  created = 0
  started = 0
  pulled = 0
  removed = 0
  inspected = 0
  service = ''
  configuration = ''
  readonly container = 'c'.repeat(64)
  missingStartReply = true
  missingRemoveReply = false
  objectAbsent = false
  selectedEndpoint = 'unix:///controlled-docker.sock'
  constructor(environment: Readonly<Record<string, string>> = {}) {super(environment)}
  override async local() {}
  override get endpoint() {return this.selectedEndpoint}
  override async run(args: readonly string[], signal?: AbortSignal): Promise<string> {
    if (args[0] === 'info') return JSON.stringify({OSType: 'linux', MemoryLimit: true, PidsLimit: true, CpuCfsQuota: true})
    if (args[0] === 'image' && args[1] === 'inspect') {
      if (!this.pulled) throw new DockerFailure('image', '1', 'No such image: fixture')
      return '"sha256:' + 'a'.repeat(64) + '"'
    }
    if (args[0] === 'image' && args[1] === 'pull') {this.pulled++; return ''}
    if (args[1] === 'create') {
      this.created++
      this.service = args.find(arg => arg.startsWith('berry.service='))!.slice('berry.service='.length)
      this.configuration = args.find(arg => arg.startsWith('berry.configuration='))!.slice('berry.configuration='.length)
      return this.container
    }
    if (args[1] === 'start') {this.started++; if (this.missingStartReply) throw new DockerFailure('start', '1', 'Lost acknowledgement'); return ''}
    if (args[1] === 'inspect') {
      this.inspected++
      assert.equal(args[2], this.container, 'Observation uses the recorded ID, not the name')
      if (this.removed || this.objectAbsent) throw new DockerFailure('inspect', '1', 'No such container: fixture')
      return JSON.stringify({id: this.container, image: 'sha256:' + 'a'.repeat(64), state: 'running', running: true, exitCode: 0,
        service: this.service, configuration: this.configuration})
    }
    if (args[1] === 'wait') return new Promise((_, reject) => {
      if (signal?.aborted) reject(signal.reason)
      else signal?.addEventListener('abort', () => reject(signal.reason), {once: true})
    })
    if (args[1] === 'rm') {assert.equal(args[3], this.container); this.removed++; if (this.missingRemoveReply) throw new DockerFailure('rm', '1', 'Lost acknowledgement'); return ''}
    throw new Error('Unexpected Docker operation: ' + args.join(' '))
  }
}
