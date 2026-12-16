import {terminalLine, terminalValue, terminalWidth} from './terminal-rows.ts'
import {TerminalTable} from './terminal-table.ts'
import {trialCost} from '../evals/report.ts'
import type {evaluatePackage, EvaluationProgress} from '../evals/package.ts'

type CaseResult = Extract<EvaluationProgress, {type: 'result'}>['trial']

export const seconds = (ms: number) => (ms / 1000).toFixed(1) + 's'

// Intl rounds decimal strings directly. Rounding belongs only to terminal output.
const costDigits = 4
const usd = new Intl.NumberFormat('en-US', {style: 'currency', currency: 'USD', useGrouping: false, minimumFractionDigits: costDigits, maximumFractionDigits: costDigits})
export function displayUSD(value: string | number | null) {return value === null ? 'unknown' : usd.format(value as number | `${number}`)}

function diagnostics(trial: CaseResult, details: boolean) {
  const lines: string[] = []
  for (const grade of trial.assessment?.grades ?? []) {
    if (grade.status === 'pass' && !grade.findings?.length) continue
    const reason = details ? grade.explanation : grade.findings?.[0]?.summary ?? grade.explanation
    lines.push(`  ${grade.status.toUpperCase()}  ${grade.id} · ${reason}`)
    if (details) for (const finding of grade.findings ?? []) lines.push(`  ${finding.layer} (${finding.confidence}) · ${finding.summary} [${finding.evidence.join(', ')}]`)
    if (grade.evidence.length) lines.push('  Evidence  ' + grade.evidence.join(', '))
  }
  for (const error of trial.errors) lines.push(`  ${error.phase} · ${error.message}`)
  return lines.map(terminalLine)
}

export class EvaluationResults {
  readonly #names: readonly string[]
  readonly #runs: number
  readonly #graders: boolean
  readonly #table: TerminalTable

  constructor(scenarios: readonly string[], repetitions: number, graders: boolean) {
    this.#runs = repetitions
    this.#graders = graders
    const names = scenarios
    this.#names = names
    // The whole population is known before admission. Reserve its longest label
    // once so a later result cannot move the numeric columns in scrollback.
    const nameWidth = Math.max(...names.map(name => terminalWidth(terminalLine(name))))
    const run = this.runLabel(repetitions)
    this.#table = new TerminalTable(['Result', 'Case', ...(run ? ['Run'] : []), 'First Response', 'Duration', 'Agent Cost', ...(graders ? ['Grader Cost'] : []), 'Total Cost'],
      [12, nameWidth, ...(run ? [run.length] : [])], 2)
  }
  get total() {return this.#names.length * this.#runs}
  name(index: number) {return this.#names[index]!}
  runLabel(run: number) {return this.#runs > 1 ? run + '/' + this.#runs : ''}

  row(trial: CaseResult, columns?: number, details = false) {
    const spend = trial.subjectSpend
    const cost = trialCost(trial)
    const first = trial.userLatency?.find(step => step.status === 'done')
    const color = {pass: 'green', fail: 'red', error: 'red', inconclusive: 'yellow', interrupted: 'yellow'} as const
    const run = this.runLabel(trial.repetition)
    const cells = [{text: trial.status.toUpperCase(), style: color[trial.status]}, this.name(trial.caseIndex), ...(run ? [run] : []),
      first ? seconds(first.durationMs) : 'unobserved', seconds(trial.elapsedMs), displayUSD(spend?.confirmedUSD ?? null),
      ...(this.#graders ? [displayUSD(cost.grader)] : []), displayUSD(cost.total)]
    const lines = [this.#table.row(cells, columns)]
    if (spend && !spend.complete) lines.push('  Agent Cost is confirmed spend only. Total unknown.')
    return [...lines, ...diagnostics(trial, details)].join('\n')
  }

  summary(report: Awaited<ReturnType<typeof evaluatePackage>>) {
    const passed = terminalValue(`${report.counts.pass ?? 0}/${report.requested}`, 'bold')
    const lines = ['\n' + passed + (report.requested === 1 ? ' run passed' : ' runs passed')]
    if (this.#runs > 1) {
      const consistent = report.cases.filter(item => item.passed === this.#runs).length
      lines[0] += ` · ${consistent}/${report.cases.length} case${report.cases.length === 1 ? '' : 's'} passed every run`
      for (const [i, item] of report.cases.entries()) if (item.passed < this.#runs)
        lines.push('  ' + terminalLine(this.name(i)) + '  ' + this.runLabel(item.passed) + ' passed')
    }
    if (report.assessable < report.requested) lines.push(`${report.assessable}/${report.requested} runs assessable`)
    if (report.status === 'interrupted' || report.attempted < report.requested)
      lines.push(`${report.counts.interrupted ?? 0} interrupted · ${report.requested - report.attempted} unstarted`)
    for (const [label, spend] of [['Agent', report.subjectSpend], ['Evaluator', report.evaluatorSpend]] as const)
      lines.push(label + ' cost: ' + terminalValue(displayUSD(spend.confirmedUSD), 'bold') + (spend.totalUSD === null ? ' confirmed, total unknown' : ''))
    lines.push('Total Cost: ' + displayUSD(report.totalUSD))
    if (report.budgetUsage) lines.push(`Evaluation budget: ${displayUSD(report.budgetUsage.usd)} used, ${displayUSD(report.budgetUsage.reserved_usd)} reserved, ${displayUSD(report.settings.budgetUSD!)} limit`)
    if (report.subjectSpend.meanUSDPerSuccess !== null)
      lines.push('USD per confirmed success: ' + displayUSD(report.subjectSpend.meanUSDPerSuccess))
    lines.push('Report: ' + terminalLine(report.reportPath))
    return lines.join('\n')
  }
}
