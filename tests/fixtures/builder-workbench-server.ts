import {randomBytes} from 'node:crypto'
import {join} from 'node:path'
import {builderWorkbenchFixture, type WorkbenchOptions} from './builder-workbench.ts'
import {Server} from '../../server/http.ts'
import {Agents} from '../../machine/agents.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {CloudAccount} from '../../composition/cloud-account.ts'
import {ComponentAccess} from '../../composition/component-access.ts'
import {SecretVault} from '../../components/secrets/vault.ts'
import {Secrets} from '../../machine/secrets.ts'
import {accountService} from '../../evals/fixtures/account-service.ts'
import type {CodeRuntime} from '../../machine/code.ts'

export async function builderWorkbenchServer(clientOrigin: string, runtime?: CodeRuntime, options?: WorkbenchOptions) {
  const f = await builderWorkbenchFixture(runtime, options), clock = new SystemClock(), peer = await accountService()
  Object.assign(peer.state, {registered:true, verified:true, password:'controlled-workbench-password', name:'Workbench evaluator'})
  const vault = new SecretVault('vault', join(f.directory, 'workbench-vault')), secrets = new Secrets(f.machine.state!, vault.storeIdentity)
  secrets.admit('vault', 'Workbench evaluation vault', vault)
  const access = new ComponentAccess(f.machine, clock, 'workbench-account')
  const account = new CloudAccount({clock, machineId:f.machine.id, state:access.state,
    stores:() => secrets.snapshot(), credentials:secrets.manage('Workbench account', [{name:'WORKBENCH_ACCOUNT',destination:'cloud:workbench-account'}])},
  {id:'workbench-account',origin:peer.origin,secret:'WORKBENCH_ACCOUNT'})
  await account.start()
  await account.send({action:'signin',email:peer.email,password:peer.state.password}, AbortSignal.timeout(15000))
  const token = randomBytes(32).toString('hex')
  const agents = new Agents(f.machine, {entry:f.entry, executionId:f.conversation, limits:f.limits}, clock)
  // The ordinary host channels: components, services and the workspace view.
  const server = new Server(f.machine, agents, {token, clientOrigin, limits:f.limits}, clock, [account, ...f.channels.filter(channel => channel.name !== 'account')])
  f.server.attach(server)
  return {...f, connection:{url:await server.listen(), token, sameHost:true}, close:async () => {
    await account.close(); vault.close(); await peer.close(); await f.close()
  }}
}
