import assert from 'node:assert/strict'
import {join} from 'node:path'
import {scenario} from '../scenario.ts'
import {ControlledDocker} from '../../tests/fixtures/docker.ts'
import {SecretVault} from '../../tests/fixtures/secrets.ts'
import {compose} from '../../composition/compose.ts'
import {ComponentAccess} from '../../composition/component-access.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {ContainerServiceDriver} from '../../components/container/driver.ts'
import {Services, ServiceUncertain} from '../../machine/services.ts'

export default scenario({id: 'container-lifecycle', version: '1', boundary: 'contract', modelMode: 'controlled', timeoutMs: 60000, evidenceBytes: 16777216,
  description: 'The original container driver and Services retain exact ownership after lost start acknowledgement, recover through State and refuse a replaced daemon object. Docker responses are controlled.',
  async run(context) {
    const docker = new ControlledDocker(), vault = new SecretVault(join(context.directory, 'vault')), clock = new SystemClock()
    const path = join(context.directory, 'machine.sqlite')
    let machine = await compose(path, [], 1, {log: context.log})
    let driver = new ContainerServiceDriver('container', docker, new ComponentAccess(machine, clock, 'container').state, vault, machine.id)
    let services = new Services(machine.state!, [driver], clock, undefined, context.log)
    context.defer('machine', async () => {await services.close(); await machine.close()})
    context.collect('history', async () => context.evidence.save('history.bundle', await machine.export(), 'application/json'))
    const configuration = {image: 'example.com/stack@sha256:' + 'a'.repeat(64)}
    await assert.rejects(driver.validate({image: 'mutable:latest'}), /immutable/)
    const receipt = await services.start('stack', 'container', configuration, 'original')
    assert.equal(receipt.status, 'unknown')
    await services.close(); await machine.close()
    machine = await compose(path, [], 1, {log: context.log})
    driver = new ContainerServiceDriver('container', docker, new ComponentAccess(machine, clock, 'container').state, vault, machine.id)
    services = new Services(machine.state!, [driver], clock, undefined, context.log)
    await services.open()
    assert.equal((await services.read(receipt.id) as {running: boolean}).running, true)
    assert.equal(docker.created, 1); assert.equal(docker.started, 1); assert.equal(docker.pulled, 1)
    docker.configuration = 'replaced'
    await assert.rejects(driver.inspect(receipt.id, configuration), ServiceUncertain)
    assert.equal(docker.removed, 0)
    const ownership = await new ComponentAccess(machine, clock, 'container').state.get('containers', receipt.id)
    docker.configuration = (ownership.value as {configuration: string}).configuration
    await services.stop(receipt.id)
    assert.equal(docker.removed, 1)
    assert.equal((await services.list() as {status: string}[])[0]!.status, 'stopped')
    await context.evidence.json('acceptance', {passed: true, receipt, ownership, created: docker.created, started: docker.started, removed: docker.removed})
  },
  graders: [{id: 'container-ownership', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{passed: boolean; created: number; started: number; removed: number}>('acceptance')
    return {status: result.passed && result.created === 1 && result.started === 1 && result.removed === 1 ? 'pass' : 'fail', explanation: 'Exact retained daemon identity is recovered without repeating uncertain creation/start. Actual OS resource enforcement is a separate infrastructure witness.', evidence: ['acceptance', 'history.bundle']}
  }}],
})
