// The world's verified result is the team's score. This module only decides
// whether a game's evidence supports reporting that score as the harness's own.
export type SeatEvidence = Readonly<{exit: number | null; startedAt?: number; endedAt?: number; outcome?: string; error?: string;
  rounds?: readonly Readonly<{round: number; status: string; startedAt: number; endedAt: number}>[]}>

export type Evidence = Readonly<{
  result: Readonly<Record<string, unknown>> | null
  replay: Readonly<{verified?: boolean; success?: boolean; ticks?: number; runId?: string; expectedConfig?: boolean; error?: string; progress?: Progress}>
  seats: readonly SeatEvidence[]
  loopUntil: number
  minimumSimSpeed: number | null
  refusedRoutes: Readonly<Record<string, number>>
}>

const tickSeconds = 0.1

export function judge(evidence: Evidence) {
  const {result, replay, seats} = evidence
  const invalid: string[] = [], degraded: string[] = []
  const ticks = typeof result?.ticks === 'number' ? result.ticks : null
  const started = typeof result?.clock_started_utc === 'string' ? Date.parse(result.clock_started_utc) : NaN
  const gameEnd = ticks !== null && Number.isFinite(started) ? started + ticks * tickSeconds * 1000 : null
  if (!result || result.done !== true) invalid.push('The world saved no finished game.')
  if (replay.error) invalid.push('The independent replay failed: ' + replay.error)
  else {
    if (replay.verified !== true) invalid.push('The independent replay did not verify the transcript.')
    if (result && (replay.success !== result.success || replay.ticks !== result.ticks || replay.runId !== result.run_id))
      invalid.push('The independent replay and the world result describe different games.')
    if (replay.expectedConfig !== true) invalid.push('The recorded world config differs from the task settings.')
  }
  if (result && result.n_ants !== seats.length) invalid.push('The world counted a different number of ants than seats.')
  const applied = Array.isArray(result?.commands_applied) ? result.commands_applied as number[] : []
  const readied = Array.isArray(result?.deadline_readied_seats) ? result.deadline_readied_seats as number[] : []
  const rows = seats.map((seat, index) => {
    const reasons: string[] = []
    if (readied.includes(index)) reasons.push('the world readied it at the deadline')
    if (!applied[index]) reasons.push('it applied no command')
    // A session may stop on its own only once the game is over or the loop window has closed.
    // The launcher stops the seats that are still running after the world has exited.
    const stoppedEarly = seat.endedAt !== undefined && gameEnd !== null && seat.endedAt < Math.min(gameEnd, evidence.loopUntil)
    if (stoppedEarly) reasons.push('its session ended ' + Math.round((gameEnd - seat.endedAt!) / 1000) + ' s before the game did'
      + (seat.error ? ' (' + seat.error + ')' : ''))
    else if (seat.startedAt === undefined) reasons.push('its session left no summary')
    return {seat: index, exit: seat.exit, outcome: seat.outcome ?? (seat.error ? 'ended with ' + seat.error : null), rounds: seat.rounds?.map(round => round.status) ?? [],
      commandsApplied: applied[index] ?? 0, readiedAtDeadline: readied.includes(index), stoppedEarly, problems: reasons}
  })
  for (const row of rows) for (const problem of row.problems) degraded.push(`Seat ${row.seat}: ${problem}.`)
  if (evidence.minimumSimSpeed !== null && evidence.minimumSimSpeed < 0.98)
    degraded.push(`The world clock ran as slow as ${evidence.minimumSimSpeed.toFixed(3)} of real time.`)
  const refused = Object.entries(evidence.refusedRoutes)
  return {
    validity: invalid.length ? 'invalid' : degraded.length ? 'degraded' : 'valid',
    success: !invalid.length && result?.success === true && result.verified === true,
    gameSeconds: ticks === null ? null : ticks * tickSeconds,
    invalid, degraded, seats: rows,
    notes: refused.length ? ['Seats requested routes outside the agent interface: ' + refused.map(([route, count]) => `${route} ×${count}`).join(', ') + '.'] : [],
  } as const
}

export type Progress = Readonly<{wayToGoal: number; gates: number; gatesTotal: number}>

export function markdown(report: ReturnType<typeof judge> & {progress?: Progress | null}, manifest: Readonly<Record<string, unknown>>): string {
  const lines = [`# AntBench game: ${manifest.task}`, '',
    `- Result: **${report.success ? 'success' : 'no success'}** after ${report.gameSeconds?.toFixed(1) ?? '?'} s of game time`,
    ...(report.progress ? [`- Progress: the load covered ${(report.progress.wayToGoal * 100).toFixed(1)}% of the way to its goal and cleared ${report.progress.gates} of ${report.progress.gatesTotal} gates`] : []),
    `- Evidence: **${report.validity}**`,
    `- Model: ${manifest.model} (${JSON.stringify(manifest.config)})`,
    `- Berry ${manifest.berryCommit}, dataset ${manifest.datasetCommit}, prompt version ${manifest.promptVersion}, signals ${manifest.comms ?? 'none'}, watch ${manifest.watch ? 'on' : 'off'}, learning seat ${manifest.reflex ? 'on' : 'off'}${manifest.culture ? ', shared rules on' : ''}${manifest.gameSeconds ? `, game capped at ${manifest.gameSeconds} s` : ''}`, '']
  for (const [title, items] of [['Why the evidence is invalid', report.invalid], ['What degraded the game', report.degraded], ['Notes', report.notes]] as const)
    if (items.length) lines.push(`## ${title}`, '', ...items.map(item => '- ' + item), '')
  lines.push('## Seats', '', '| Seat | Commands applied | Readied at deadline | Rounds | Session | Exit |', '| --- | --- | --- | --- | --- | --- |',
    ...report.seats.map(seat => `| ${seat.seat} | ${seat.commandsApplied} | ${seat.readiedAtDeadline ? 'yes' : 'no'} | ${seat.rounds.join(', ') || '-'} | ${seat.outcome ?? '-'}${seat.stoppedEarly ? ' (ended early)' : ''} | ${seat.exit ?? '-'} |`), '')
  return lines.join('\n')
}
