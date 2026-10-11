import {randomBytes} from 'node:crypto'
import {join} from 'node:path'
import {builderReviewFixture} from './builder-review.ts'
import {Server} from '../../server/http.ts'
import {Agents} from '../../machine/agents.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {CloudAccount} from '../../composition/cloud-account.ts'
import {ComponentAccess} from '../../composition/component-access.ts'
import {SecretVault} from '../../components/secrets/vault.ts'
import {Secrets} from '../../machine/secrets.ts'
import {accountService} from '../../evals/fixtures/account-service.ts'
import type {CodeRuntime} from '../../machine/code.ts'

export async function builderReviewServer(clientOrigin: string, runtime?: CodeRuntime) {
  const f = await builderReviewFixture(runtime), clock = new SystemClock(), peer = await accountService()
  Object.assign(peer.state, {registered:true, verified:true, password:'controlled-review-password', name:'Review evaluator'})
  const vault = new SecretVault('vault', join(f.directory, 'review-vault')), secrets = new Secrets(f.machine.state!, vault.storeIdentity)
  secrets.admit('vault', 'Review evaluation vault', vault)
  const access = new ComponentAccess(f.machine, clock, 'review-account')
  const account = new CloudAccount({clock, machineId:f.machine.id, state:access.state, content:access.content,
    stores:() => secrets.snapshot(), credentials:secrets.manage('Review account', [{name:'REVIEW_ACCOUNT',destination:'cloud:review-account'}])},
  {id:'review-account',origin:peer.origin,secret:'REVIEW_ACCOUNT'})
  await account.start()
  await account.send({action:'signin',email:peer.email,password:peer.state.password}, AbortSignal.timeout(15000))
  const token = randomBytes(32).toString('hex')
  const agents = new Agents(f.machine, {entry:f.entry, executionId:f.conversation, limits:f.limits}, clock)
  const server = new Server(f.machine, agents, {token, clientOrigin, limits:f.limits}, clock, [account, f.ui])
  f.server.attach(server)
  return {...f, connection:{url:await server.listen(), token, sameHost:true}, close:async () => {
    await account.close(); vault.close(); await peer.close(); await f.close()
  }}
}
