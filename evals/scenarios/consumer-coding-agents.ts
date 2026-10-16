import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'
import {readSections, readSteps} from '../steps.ts'
import {uxGrader} from '../graders/ux.ts'

type Acceptance = {agents: readonly {title: string; sections: Readonly<Record<string, boolean | null>>; failed: readonly string[]}[]}

// The coding agents and their sign-in belong to the person's Windows account,
// so the trial borrows that account's home (`nativeHome`, evals/README.md);
// the app's data, machine, History and workspace stay in the trial.
async function windowsHome(): Promise<string> {
  if (process.platform === 'win32') return process.env.USERPROFILE ?? ''
  const {stdout} = await promisify(execFile)('/mnt/c/Windows/System32/cmd.exe', ['/d', '/c', 'echo %USERPROFILE%'], {encoding: 'utf8', timeout: 30000})
  return stdout.trim()
}

// Three real coding sessions, each with three requests of up to twelve minutes, adding and finalization.
export default scenario({id: 'consumer-coding-agents', version: '2', boundary: 'desktop', modelMode: 'live', timeoutMs: 9000000, assessmentTimeoutMs: 600000, evidenceBytes: 536870912,
  description: 'A person adds Claude Code, Codex and OpenCode from "Available on your computer" in Agents with their existing sign-in, has each create and test a small Node.js project in the working folder while answering its permission requests in Berry, then continues each conversation with a follow-up and after a reload.',
  async run(context) {
    const nativeHome = await windowsHome()
    await context.evidence.json('native-home', {nativeHome})
    // The coding agents work with their own sign-in; no provider key reaches
    // their processes. Berry's own Assistant has a model, as a person's account
    // gives one, so Home opens it as it does on a new machine.
    const desktop = await DesktopDriver.open(context, {credentials: ['OPENROUTER_API_KEY'], nativeHome})
    await desktop.run('evals/journeys/consumer-coding-agents.ts')
  },
  graders: [{id: 'consumer-coding-agents', version: '1', required: true, async assess(evidence) {
    const names = ['desktop/acceptance', 'desktop/result', 'native-home'].filter(name => evidence.index.entries.some(entry => entry.name === name))
    if (!names.includes('desktop/acceptance')) return {status: 'fail', explanation: 'The journey ended before it recorded what each agent did.', evidence: names}
    const acceptance = await evidence.json<Acceptance>('desktop/acceptance'), steps = await readSteps(evidence)
    const reasons = new Map((await readSections(evidence)).map(section => [section.name, section.error?.split('\n')[0]?.slice(0, 300)]))
    // Each agent answers for its own sections: why each failed, what else went wrong and the platform errors its steps met.
    const failures = acceptance.agents.flatMap(agent => {
      const errors = steps.filter(step => step.section !== undefined && Object.hasOwn(agent.sections, step.section)).reduce((sum, step) => sum + step.errors.length, 0)
      return [...Object.entries(agent.sections).filter(([, passed]) => passed !== true)
        .map(([name, passed]) => `${name}: ${passed === null ? 'did not run' : reasons.get(name) ?? 'failed'}`),
        ...agent.failed.map(reason => `${agent.title}: ${reason}`), ...errors ? [`${agent.title}: ${errors} platform error${errors === 1 ? '' : 's'} during its steps`] : []]
    })
    return {status: acceptance.agents.length && !failures.length ? 'pass' : 'fail', evidence: names,
      explanation: failures.length ? failures.join('; ') : 'Each agent was added from discovery with its existing sign-in, built a project whose files and tests pass when checked in the trial workspace, had every permission request presented and allowed in Berry, reported the result, and completed a follow-up and a request after a reload in one agent session, with no platform error.'}
  }}, uxGrader()],
})
