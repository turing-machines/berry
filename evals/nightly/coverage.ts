import type {NightResult} from './runner.ts'

// Mapping to the reviewed public-surface obligations in README.md. Association
// alone is not acceptance: required grades, evidence and the actual boundary
// remain attached to each individual trial. Empty rows stay visible as gaps.
const obligations: readonly (readonly [string, readonly string[], string?])[] = [
  ['native execution and composition', ['finite', 'agent-builder-workflow', 'office-planning']],
  ['authoring guides and patterns', ['patterns', 'agent-builder']],
  ['manifest imports and portable bundles', ['bundle', 'agent-builder']],
  ['preparation, installation and revision', ['agent-builder', 'preinstalled']],
  ['Builder development and acceptance', ['agent-builder', 'office-spreadsheet', 'office-knowledge', 'office-planning', 'workflows-operations', 'workflows-reconciliation', 'presentations']],
  ['checkpoints, resume and handoff', ['workflows-long-horizon', 'workflows-unattended']],
  ['Assistant routing and delegation', ['conversation', 'assistant-work', 'thread-routing'], 'Fifty-one routing decisions in seven conversations with a live classifier and controlled agents; Assistant answers are graded separately.'],
  ['generation, classification and streaming', ['model-capabilities', 'agent-builder-delivery-decisions', 'ui-guide-choice', 'runtime-templates']],
  ['dynamic model configuration and Tool masking', ['model-configuration']],
  ['native media and provider transport', ['model-capabilities', 'development-desktop']],
  ['context selection, compaction and templates', ['context-retention', 'runtime-templates', 'trajectory-stress'], 'Live automatic compaction quality remains a separate gap.'],
  ['shared and instance State', ['resident', 'workflows-invoice-intake', 'workflows-contact-cleaning', 'workflows-inbox-triage', 'workflows-operations']],
  ['Control admission, limits and cancellation', ['finite', 'workflows-long-horizon', 'host-capabilities']],
  ['History, Content and recovery', ['finite', 'startup-stress', 'trajectory-stress']],
  ['workspace files and directory exchange', ['workflows-invoice-intake', 'workflows-diff-review']],
  ['Computer processes, terminals and recovery', ['host-capabilities']],
  ['Docker sandbox and workspace quotas', ['sandbox', 'workspace-volume'], 'Requires a pinned local Docker image; unavailable OS infrastructure is a failed precondition, never a skipped pass.'],
  ['Services and native process IO', ['presentations', 'development-desktop']],
  ['container package lifecycle', ['container-lifecycle'], 'Controlled daemon acknowledgements; real OCI execution and resource enforcement require the provisioned infrastructure profile.'],
  ['Schedules and unattended continuation', ['workflows-feed-digest', 'workflows-unattended']],
  ['execution discovery, messages and ports', ['resident', 'agent-builder-workflow']],
  ['Browser navigation and application interaction', ['presentations', 'development-desktop']],
  ['search, fetch, preview and download', ['web-adapters']],
  ['MCP connections and catalogs', ['mcp-connections']],
  ['mail transport and inbound cursors', ['mail-admission'], 'Controlled HTTP and exact native admission; actual remote delivery is not measured.'],
  ['notifications and reminders', ['host-capabilities'], 'An OS notification claim does not prove human observation.'],
  ['generated UI and application actions', ['presentations', 'development-desktop']],
  ['all finite UI protocol profiles', ['embedded-interface', 'ui-protocols', 'public-clients'], 'Finite A2UI/MCP Apps contracts and actual HTML desktop embedding; Official AG-UI finite execution is covered; protocol-specific desktop visual acceptance remains separate.'],
  ['component management lifecycle', ['components', 'component-settings', 'component-upgrade']],
  ['machine configuration and partial availability', ['machine-configuration']],
  ['secret custody and destination grants', ['components', 'component-settings'], 'These UI journeys do not replace the complete custody contract suite.'],
  ['Usage thresholds and uncertain charges', ['usage-accounting'], 'Synthetic accounting contract is separate from real nightly provider spending.'],
  ['local transcription and model servers', ['model-server'], 'Controlled transport and package declarations; ASR recognition quality and real deployment require provisioned models.'],
  ['desktop and installed-client recovery', ['desktop-smoke', 'desktop', 'client-navigation', 'preinstalled', 'presentations']],
  ['CLI, HTTP and portable code', ['finite', 'bundle', 'public-clients']],
  ['external Terminal-Bench operation', [], 'External benchmark inputs and OCI resources must be provisioned separately.'],
]

export function coverage(trials: readonly NightResult[]) {
  return obligations.map(([capability, cases, limitation]) => {
    const selected = trials.filter(item => cases.includes(item.family ?? item.id))
    return {capability, scope: capability === 'external Terminal-Bench operation' ? 'external-benchmark' : 'machine', mappedCases: cases, ...(limitation ? {limitation} : {}),
      unselectedCases: cases.filter(id => !selected.some(item => (item.family ?? item.id) === id)),
      status: !cases.length ? 'unimplemented' : !selected.length ? 'not-selected'
        : selected.every(item => item.status === 'not-run') ? 'not-exercised'
        : new Set(selected.map(item => item.family ?? item.id)).size < cases.length ? 'partial-selection'
        : selected.every(item => item.status === 'pass' && !item.accountingHold && item.report?.assessment?.status === 'pass' && item.report.assessment.grades.some(grade => grade.required)
          && item.report.assessment.grades.filter(grade => grade.required).every(grade => grade.status === 'pass')) ? 'mapped-witnesses-passed' : 'inspect-trials',
      trials: selected.map(item => ({id: item.id, family: item.family ?? item.id, round: item.round ?? 1, status: item.status, boundary: item.boundary, modelMode: item.modelMode,
        directory: item.directory, assessment: item.report?.assessment?.id ?? null}))}
  })
}

export function coverageSummary(trials: readonly NightResult[]) {
  const rows = coverage(trials), machine = rows.filter(row => row.scope === 'machine')
  return {machineObligations: machine.length, mappedMachineObligations: machine.filter(row => row.mappedCases.length).length,
    selectedMachineObligations: machine.filter(row => row.mappedCases.length && !row.unselectedCases.length).length,
    passedMachineObligations: machine.filter(row => row.status === 'mapped-witnesses-passed').length,
    externalGaps: rows.filter(row => row.scope === 'external-benchmark' && row.status !== 'mapped-witnesses-passed').map(row => row.capability),
    unmappedCases: [...new Set(trials.map(item => item.family ?? item.id))].filter(id => !rows.some(row => row.mappedCases.includes(id))),
    interpretation: 'Counts cover the reviewed public-surface inventory, not code branches, arbitrary tasks, adversarial grader isolation or all model/provider combinations. Mapping is not execution or acceptance.'}
}
