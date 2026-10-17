import {randomUUID} from 'node:crypto'
import type {HostedMachine, HostingOffer} from '@berry/cloud-client/machines'

/** Controlled transport peer; actual transaction admission is tested in Cloud. */
export class HostingPeer {
  readonly accountId: string
  active = false
  drop = false
  wrongOwner = false
  requests: {path: string; method: string; input: unknown}[] = []
  machines: HostedMachine[] = []
  profile: HostingOffer | null = {revision: 'sha256:' + 'a'.repeat(64), region: 'us-test', storageMiB: 1024,
    resources: {memoryMiB: 512, cpuMillis: 100, cpuLimitMillis: 1000}}
  constructor(accountId: string) {this.accountId = accountId}
  handle(url: URL, method: string, input: Record<string, string> | null) {
    this.requests.push({path: url.pathname, method, input})
    const refuse = () => ({status: 409, body: {error: {code: 'conflict', message: 'Controlled revision changed; inspect the original machine'}}})
    if (url.pathname === '/api/services/account/v1/hosting') return {status: 200, body: {profile: this.profile}}
    if (method === 'GET' && url.pathname === '/api/services/account/v1/machines') return {status: 200, body: this.machines.filter(m => m.id > (url.searchParams.get('after') ?? '')).sort((a,b) => a.id.localeCompare(b.id)).slice(0,50)}
    if (method === 'POST' && url.pathname === '/api/services/account/v1/machines') {
      let machine = this.machines.find(m => m.id === input!.id)
      if (machine ? machine.hosting.profileRevision !== input!.profileRevision : this.profile?.revision !== input!.profileRevision) return refuse()
      if (!machine) {
        machine = {id: input!.id!, accountId: this.accountId, region: this.profile!.region, kind: 'hosted', desired: 'running',
          revision: '1', epoch: '0', refusal: null, hosting: {profileRevision: input!.profileRevision!, storageMiB: this.profile!.storageMiB,
            resources: this.profile!.resources, observed: null}}
        this.machines.push(machine)
      }
      const drop = this.drop; this.drop = false
      return {status: 202, body: this.wrongOwner ? {...machine, accountId: randomUUID()} : machine, drop}
    }
    const path = /^\/api\/services\/account\/v1\/machines\/([^/]+)(\/desired|\/access|\/hosting)$/.exec(url.pathname)
    const machine = this.machines.find(m => m.id === path?.[1])
    if (!machine) return {status: 404, body: {error: {code: 'absent', message: 'Hosted machine is absent'}}}
    if (method === 'POST' && path?.[2] === '/access') return {status: 200, body: {contract: 'berry-hosted-connection-v1', origin: url.origin,
      accountId: this.wrongOwner ? randomUUID() : this.accountId, machineId: machine.id, token: 'bha1.controlled.transport', expiresAt: Date.now() + 299_000}}
    if (method === 'PUT' && path?.[2] === '/desired') {
      if (machine.revision !== input!.expectedRevision && !(machine.revision === String(BigInt(input!.expectedRevision!) + 1n) && machine.desired === input!.desired)) return refuse()
      const updated = {...machine, desired: input!.desired as 'running' | 'stopped', revision: String(BigInt(input!.expectedRevision!) + 1n)}
      this.machines[this.machines.indexOf(machine)] = updated
      const drop = this.drop; this.drop = false
      return {status: 202, body: updated, drop}
    }
    return {status: 200, body: this.wrongOwner ? {...machine, accountId: randomUUID()} : machine}
  }
}
