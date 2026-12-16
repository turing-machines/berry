import type {NightResult} from './runner.ts'

// Coverage of public operations in the nightly campaign. Association
// alone is not acceptance: required grades, evidence and the actual boundary
// remain attached to each individual trial. Empty rows stay visible as gaps.
const obligations: readonly (readonly [string, readonly string[], string?])[] = [
  ['native execution and composition', ['finite']],
  ['authoring guides and patterns', []],
  ['manifest imports and portable bundles', []],
  ['preparation, installation and revision', []],
  ['checkpoints, resume and handoff', []],
  ['Thread routing and delegation', []],
  ['generation, classification and streaming', []],
  ['dynamic model configuration and Tool masking', []],
  ['native media and provider transport', []],
  ['context templates', [], 'Automatic compaction recovery is exercised by the runtime model tests; the nightly campaign does not grade live summary quality.'],
  ['shared and instance State', ['resident']],
  ['Control admission, limits and cancellation', ['finite']],
  ['History, Content and recovery', ['finite']],
  ['workspace files and directory exchange', []],
  ['Computer processes, terminals and recovery', []],
  ['Docker sandbox and workspace quotas', ['workspace-volume'], 'Requires a pinned local Docker image; unavailable OS infrastructure is a failed precondition, never a skipped pass.'],
  ['Services and native process IO', []],
  ['Schedules and unattended continuation', []],
  ['execution discovery, messages and ports', ['resident']],
  ['Browser navigation and application interaction', []],
  ['search, fetch, preview and download', ['web-adapters']],
  ['MCP connections and catalogs', []],
  ['mail transport and inbound cursors', ['mail-admission'], 'Controlled HTTP and exact native admission; actual remote delivery is not measured.'],
  ['notifications and reminders', [], 'An OS notification claim does not prove human observation.'],
  ['generated UI and application actions', []],
  ['finite AG-UI execution', ['public-clients']],
  ['package management lifecycle', []],
  ['runtime configuration and partial availability', []],
  ['secret custody and destination grants', [], 'These UI journeys do not replace the complete custody contract suite.'],
  ['Usage thresholds and uncertain charges', []],
  ['local transcription and model servers', ['model-server'], 'Controlled transport and package declarations; ASR recognition quality and real deployment require provisioned models.'],
  ['CLI, HTTP and portable code', ['finite', 'public-clients']],
  ['external Terminal-Bench operation', [], 'External benchmark inputs and OCI resources must be provisioned separately.'],
]

export function coverage(trials: readonly NightResult[]) {
  const rows = obligations.map(([capability, cases, limitation]) => {
    const selected = cases.length ? trials.filter(item => cases.includes(item.family ?? item.id)) : []
    return {capability, scope: capability === 'external Terminal-Bench operation' ? 'external-benchmark' : 'runtime', mappedCases: cases, ...(limitation ? {limitation} : {}),
      unselectedCases: cases.filter(id => !selected.some(item => (item.family ?? item.id) === id)),
      status: !cases.length ? 'unimplemented' : !selected.length ? 'not-selected'
        : selected.every(item => item.status === 'not-run') ? 'not-exercised'
        : new Set(selected.map(item => item.family ?? item.id)).size < cases.length ? 'partial-selection'
        : selected.every(item => item.status === 'pass' && !item.accountingHold && item.report?.assessment?.status === 'pass' && item.report.assessment.grades.some(grade => grade.required)
          && item.report.assessment.grades.filter(grade => grade.required).every(grade => grade.status === 'pass')) ? 'mapped-witnesses-passed' : 'inspect-trials',
      trials: selected.map(item => ({id: item.id, family: item.family ?? item.id, round: item.round ?? 1, status: item.status, boundary: item.boundary, modelMode: item.modelMode,
        directory: item.directory, assessment: item.report?.assessment?.id ?? null}))}
  })
  const runtime = rows.filter(row => row.scope === 'runtime')
  const summary = {runtimeObligations: runtime.length, mappedRuntimeObligations: runtime.filter(row => row.mappedCases.length).length,
    selectedRuntimeObligations: runtime.filter(row => row.mappedCases.length && !row.unselectedCases.length).length,
    passedRuntimeObligations: runtime.filter(row => row.status === 'mapped-witnesses-passed').length,
    externalGaps: rows.filter(row => row.scope === 'external-benchmark' && row.status !== 'mapped-witnesses-passed').map(row => row.capability),
    unmappedCases: [...new Set(trials.map(item => item.family ?? item.id))].filter(id => !rows.some(row => row.mappedCases.includes(id))),
    interpretation: 'Counts cover the reviewed public-surface inventory, not code branches, arbitrary tasks, adversarial grader isolation or all model/provider combinations. Mapping is not execution or acceptance.'}
  return {summary, obligations: rows}
}
