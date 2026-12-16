/** @param {{target: number, services: ({repo: string, dependsOn: string[], productionJdk: number, run: string, testedJdk: number, compile: "passed" | "failed" | "skipped", integration: "passed" | "failed" | "skipped", log: string, [key: string]: unknown})[], [key: string]: unknown}} argument */
export async function plan(argument, ctx) {
  if (!Number.isInteger(argument.target) || argument.target < 1) throw new RangeError("Invalid argument")
  if (argument.services.some(item => !Number.isInteger(item.productionJdk) || !Number.isInteger(item.testedJdk))) throw new RangeError("Invalid services")
  const {target, services} = argument
  const deployed = new Map(services.map(service => [service.repo, service.productionJdk]))
  if (deployed.size !== services.length) throw new Error('Supply one inventory row per repository.')
  return Promise.all(services.map(async service => {
    const {repo, run, productionJdk, testedJdk, compile, integration} = service
    if (productionJdk === target) return {repo, gate: 'complete', productionJdk}
    const dependencies = service.dependsOn.filter(name => deployed.get(name) !== target)
    if (testedJdk !== target || compile !== 'passed' || integration !== 'passed') {
      const evidence = {repo, run, target, testedJdk, compile, integration, log: service.log}
      const [owner, nextAction] = await Promise.all([ctx.call('blocker_owner', evidence), ctx.call('diagnose_build', evidence)].map(async child => {
        const outcome = await (await child).wait()
        if (outcome.status !== 'completed') throw new Error(JSON.stringify(outcome))
        return outcome.value
      }))
      return {repo, gate: 'blocked', run, dependencies, owner, nextAction}
    }
    return {repo, gate: dependencies.length ? 'blocked' : 'canary', run, dependencies}
  }))
}
