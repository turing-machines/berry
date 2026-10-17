import {modelDefaults} from '../../composition/model-defaults.ts'
import {buildComposition} from '../../native/build.ts'

export type NightCase = Readonly<{id: string; scenario: string; input?: Readonly<Record<string, unknown>>; exclusive?: boolean; repeat?: boolean}>
const api = (id: string, input?: Readonly<Record<string, unknown>>): NightCase => ({id: id.replaceAll('/', '-'), scenario: `evals/scenarios/${id}.ts`, ...(input ? {input} : {})})
const conversation = {prompt: 'Reply with exactly NIGHTLY_READY and nothing else.', expected: 'NIGHTLY_READY'}

export const canaries: readonly NightCase[] = [api('finite'), api('conversation', conversation),
  api('model-capabilities', {connections: [modelDefaults.generation.request, modelDefaults.generation.stream]}), api('agent-builder')]

// These are runnable witnesses, not a claim that all proposed scenario families
// in scenarios.md have been implemented. Every queued case retains its boundary.
export const apiCases: readonly NightCase[] = [
  api('finite'), api('resident'), api('bundle', {bundle: Buffer.from(buildComposition([{path: 'sum.md', content: '---\nname: sum\ndescription: Sum the supplied numbers deterministically.\nlanguage: javascript\n---\nexport default input => input.reduce((sum, value) => sum + value, 0)'}], 'sum')).toString(), entry: 'sum', input: [4, 8, 15, 16, 23, 42], expected: 108}), api('conversation', conversation),
  api('model-capabilities', {connections: [modelDefaults.generation.request, modelDefaults.generation.stream]}),
  {id: 'workflows-operations', scenario: 'evals/scenarios/workflows/operations.ts', input: {seed: 1}, repeat: true},
  {id: 'workflows-reconciliation', scenario: 'evals/scenarios/workflows/reconciliation.ts', input: {seed: 1}, repeat: true},
  api('context-retention'), api('public-clients'), api('container-lifecycle'), api('model-server'), api('usage-accounting'), api('assistant-work'), api('mail-admission'), api('ui-protocols'), api('model-configuration'), api('agent-builder'), api('agent-builder-workflow'), api('workflows/invoice-intake'),
  ...['spreadsheet', 'knowledge', 'planning'].map(kind => ({id: `office-${kind}`, scenario: 'evals/scenarios/workflows/office.ts', input: {kind}})),
  api('workflows/contact-cleaning'), api('workflows/inbox-triage'), api('workflows/feed-digest'), api('workflows/diff-review'),
  api('workflows/unattended', {cadence: 'real'}), api('workflows/long-horizon'),
  {...api('sandbox', {image: 'sha256:afec4fb4fb1f543c4d92bae74753d886bb51fdafc09fe1fcac8f477aa2a78354'}), exclusive: true},
  {...api('workspace-volume', {image: 'sha256:afec4fb4fb1f543c4d92bae74753d886bb51fdafc09fe1fcac8f477aa2a78354'}), exclusive: true},
  api('runtime-templates'), api('patterns'), api('agent-builder/delivery-decisions'), api('ui-guide-choice'), api('thread-routing'), api('web-adapters'),
  // Their timing grades require a quiet host, unlike model and UI task trials.
  {...api('startup-stress'), exclusive: true}, {...api('trajectory-stress'), exclusive: true},
]
export const desktopCases: readonly NightCase[] = [
  api('desktop-smoke'), api('preinstalled'), api('desktop', conversation), api('presentations'), api('development-desktop'),
  api('components'), api('client-navigation'), api('component-settings'), api('component-upgrade'), api('machine-configuration'),
  api('host-capabilities'), api('mcp-connections'), api('embedded-interface'),
]
export const faultCases: readonly NightCase[] = ['pass', 'fail', 'exercise-error', 'cleanup-error', 'collect-error', 'partial', 'exit-child', 'pass']
  .map((mode, index) => ({id: `witness-${index}-${mode}`, scenario: 'evals/fixtures/lifecycle.ts', input: {mode}}))
