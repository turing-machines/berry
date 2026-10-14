import assert from 'node:assert/strict'
import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'
import {windowsPath} from '../windows/platform.ts'
import {developmentAssembly} from '../../scripts/cloud-development.ts'

export default scenario({id: 'cloud-local', version: '1', boundary: 'desktop', modelMode: 'controlled', timeoutMs: 360000,
  description: 'Use a dedicated real local Cloud instance for packaged signup, verification, native model dispatch, quota settlement and desktop restart.',
  evidenceBytes: 33554432,
  async run(context) {
    const {origin, connection, instance, hosted = false} = context.input
    assert.ok(typeof origin === 'string' && /^http:\/\/127\.0\.0\.1:\d+$/.test(origin))
    assert.ok(typeof connection === 'string' && typeof instance === 'string' && instance.startsWith('acceptance-'))
    assert.equal(typeof hosted, 'boolean')
    const status = await (await fetch(origin + '/__dev/status', {signal: context.signal})).json() as {instance: string; generations: number; mode: string}
    assert.equal(status.instance, instance); assert.equal(status.generations, 0); assert.equal(status.mode, 'controlled-supplier')
    await context.evidence.json('cloud-before', status)
    await context.evidence.json('cloud-scope', {hosted})
    const assembly = await developmentAssembly(context.profile, connection), previous = process.env.BERRY_MACHINE_CONFIG
    try {
      process.env.BERRY_MACHINE_CONFIG = windowsPath(assembly)
      const desktop = await DesktopDriver.open(context, {credentials: ['BERRY_MACHINE_CONFIG']})
      await desktop.run('evals/journeys/cloud-local.ts', {origin, hosted})
    } finally {if (previous === undefined) delete process.env.BERRY_MACHINE_CONFIG; else process.env.BERRY_MACHINE_CONFIG = previous}
    await context.evidence.json('cloud-after', await (await fetch(origin + '/__dev/status', {signal: context.signal})).json())
  },
  graders: [{id: 'local-cloud-chain', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<Record<string, boolean>>('desktop/result')
    const {hosted} = await evidence.json<{hosted: boolean}>('cloud-scope')
    const after = await evidence.json<{counts: number; generations: number; hosted: string}>('cloud-after')
    return {status: ['signup', 'verification', 'signIn', 'modelReply', 'quotaCharged', 'retained'].every(key => result[key] === true)
      && after.counts === 1 && after.generations === (hosted ? 2 : 1) && after.hosted === (hosted ? '1' : '0')
      && (!hosted || result.hostedIdle === true) ? 'pass' : 'fail',
      explanation: 'The packaged RN client and machine used actual local Cloud authentication, enrollment, Free funding, Gateway and Ledger. Only email delivery and supplier output were controlled. This does not certify real model quality, Stripe payment or hosted process enforcement.',
      evidence: ['cloud-before', 'cloud-after', 'desktop/result', 'desktop/account-before', 'desktop/account-after', 'desktop/reply.png', 'desktop/history.bundle']}
  }}],
})
