import type {NightResult} from './runner.ts'

// Mapping to the reviewed public-surface obligations in README.md. Association
// alone is not acceptance: required grades, evidence and the actual boundary
// remain attached to each individual trial. Empty rows stay visible as gaps.
const obligations: readonly (readonly [string, readonly string[], string?])[] = [
  ['native execution and composition', ['finite', 'agent-builder-workflow', 'office-planning']],
  ['authoring guides and patterns', ['patterns', 'agent-builder']],
  ['manifest imports and portable bundles', ['bundle', 'agent-builder']],
  ['preparation, installation and revision', ['agent-builder', 'preinstalled']],
  ['Builder development and acceptance', ['agent-builder', 'office-spreadsheet', 'office-knowledge', 'office-planning', 'presentations']],
  ['checkpoints, resume and handoff', ['workflows-long-horizon', 'workflows-unattended']],
  ['Assistant routing and delegation', ['conversation'], 'The current conversation canary is narrower than full routing acceptance.'],
  ['generation, classification and streaming', ['model-capabilities', 'model-feedback', 'runtime-templates']],
  ['dynamic model configuration and Tool masking', [], 'Contract tests exist; a nightly live task is still required.'],
  ['native media and provider transport', ['model-capabilities', 'development-desktop']],
  ['context selection, compaction and templates', ['runtime-templates', 'trajectory-stress'], 'Live automatic compaction quality remains a separate gap.'],
  ['shared and instance State', ['resident', 'workflows-invoice-intake', 'workflows-contact-cleaning']],
  ['Control admission, limits and cancellation', ['finite', 'workflows-long-horizon', 'host-capabilities']],
  ['History, Content and recovery', ['finite', 'startup-stress', 'trajectory-stress']],
  ['workspace files and directory exchange', ['workflows-invoice-intake', 'workflows-diff-review']],
  ['Computer processes, terminals and recovery', ['host-capabilities']],
  ['Docker sandbox and workspace quotas', [], 'Dedicated Linux infrastructure witnesses are not migrated into this nightly catalog.'],
  ['Services and native process IO', ['presentations', 'development-desktop']],
  ['container package lifecycle', [], 'Dedicated Docker infrastructure witnesses are required.'],
  ['Schedules and unattended continuation', ['workflows-feed-digest', 'workflows-unattended']],
  ['execution discovery, messages and ports', ['resident', 'agent-builder-workflow']],
  ['Browser navigation and application interaction', ['presentations', 'development-desktop']],
  ['search, fetch, preview and download', ['web-adapters']],
  ['MCP connections and catalogs', ['mcp-connections']],
  ['mail transport and inbound cursors', [], 'Inbox triage grades document processing, not real mail delivery.'],
  ['notifications and reminders', ['host-capabilities'], 'An OS notification claim does not prove human observation.'],
  ['generated UI and application actions', ['presentations', 'development-desktop']],
  ['all finite UI protocol profiles', ['embedded-interface'], 'HTML embedding is covered; full A2UI, AG-UI and MCP Apps journeys remain gaps.'],
  ['component management lifecycle', ['components', 'component-settings', 'component-upgrade']],
  ['machine configuration and partial availability', ['machine-configuration']],
  ['secret custody and destination grants', ['components', 'component-settings'], 'These UI journeys do not replace the complete custody contract suite.'],
  ['Usage thresholds and uncertain charges', [], 'Controlled nightly tests exercise this owner; paid nights retain its observations.'],
  ['local transcription and model servers', [], 'ASR recognition quality and local service deployment need a provisioned fixture.'],
  ['desktop and installed-client recovery', ['desktop-smoke', 'desktop', 'preinstalled', 'presentations']],
  ['CLI, HTTP and portable code', ['finite', 'bundle'], 'HTTP and portable-code witnesses do not replace a CLI journey.'],
  ['external Terminal-Bench operation', [], 'External benchmark inputs and OCI resources must be provisioned separately.'],
]

export function coverage(trials: readonly NightResult[]) {
  return obligations.map(([capability, cases, limitation]) => {
    const selected = trials.filter(item => cases.includes(item.id))
    return {capability, mappedCases: cases, ...(limitation ? {limitation} : {}),
      unselectedCases: cases.filter(id => !selected.some(item => item.id === id)),
      status: !cases.length ? 'unimplemented' : !selected.length ? 'not-selected'
        : selected.every(item => item.status === 'not-run') ? 'not-exercised'
        : selected.length < cases.length ? 'partial-selection'
        : selected.every(item => item.status === 'pass') ? 'mapped-witnesses-passed' : 'inspect-trials',
      trials: selected.map(item => ({id: item.id, status: item.status, boundary: item.boundary, modelMode: item.modelMode,
        directory: item.directory, assessment: item.report?.assessment?.id ?? null}))}
  })
}
