function completed(outcome) {
  if (outcome.status !== 'completed') {
    const error = new Error(JSON.stringify(outcome))
    error.outcome = outcome.status
    throw error
  }
  return outcome.value
}

function diagnostic(result) {
  if (result.timedOut) return 'Command timed out'
  if (result.exitCode !== 0) return 'Command exited ' + (result.signal ?? result.exitCode) + ': ' + (result.stderr || result.stdout).slice(-1600)
  if (result.truncated) return 'Command output was truncated'
  return null
}

function score(output, metric) {
  const lines = output.split(/\r?\n/).filter(line => line.startsWith(metric + ':'))
  const value = lines.length === 1 && lines[0].slice(metric.length + 1).trim()
  if (!value || !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value) || !Number.isFinite(Number(value))) {
    throw new Error('Expected one finite numeric line "' + metric + ': <number>"')
  }
  return Number(value)
}

/**
 * Optimize a tracked file in the workspace Git repository. Commands are argument vectors.
 * The benchmark must print one "metric: number" line using the requested metric name.
 * Each command must exit successfully. Run dependencies must be available in a fresh worktree.
 * @param {{goal: string, target: string, benchmark: string[], metric: string, direction: "min"|"max", attempts: number, check?: string[], timeoutMs?: number}} input
 */
export async function main(input, ctx) {
  const {goal, target, benchmark, metric, direction, attempts, check, timeoutMs = 600000} = input
  if (!goal.trim() || !/^[\w.-]+$/.test(metric)) throw new Error('Supply a goal and a metric name')
  if (target.includes('\\') || /[:\x00-\x1f]/.test(target) || target.split('/').some(part => !part || part === '.' || part === '..' || part.toLowerCase() === '.git')) {
    throw new Error('Target must be a repository-relative file')
  }
  if (!Number.isSafeInteger(attempts) || attempts < 1) throw new Error('Supply a positive integer attempt limit')
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 900000) throw new Error('Command timeout must be between 1 and 900000 ms')
  if (!benchmark[0] || (check && !check[0])) throw new Error('Supply an executable for each command')

  const id = ctx.sessionId.replace(/^sha256:/, '')
  const branch = 'autoresearch/' + id
  const worktree = 'autoresearch-' + id
  async function execute(cwd, argv, timeout) {
    return completed(await (await ctx.call('computer_exec', {cwd, command: argv[0], args: argv.slice(1), timeout})).wait())
  }
  async function git(cwd, ...args) {
    const result = await execute(cwd, ['git', '--literal-pathspecs', ...args], 60000)
    const error = diagnostic(result)
    if (error) throw new Error(error)
    return result.stdout.trim()
  }
  async function inCheckout(commit, operation) {
    await git('.', 'worktree', 'add', '--detach', worktree, commit)
    let release = true
    try { return await operation() }
    catch (error) {
      // An uncertain external command may still own the worktree. Keep it for reconciliation.
      release = !(error.outcome === 'unknown' || error.outcome === 'cancelled')
      throw error
    } finally {
      if (release) await git('.', 'worktree', 'remove', '--force', worktree)
    }
  }
  async function measure(commit) {
    if (check) {
      const error = diagnostic(await execute(worktree, check, timeoutMs))
      if (error) return {error: 'Check: ' + error}
    }
    const result = await execute(worktree, benchmark, timeoutMs)
    const error = diagnostic(result)
    if (error) return {error: 'Benchmark: ' + error}
    const diff = await execute(worktree, ['git', 'diff', '--quiet', '--no-ext-diff', commit, '--'], 60000)
    if (diff.exitCode === 1) return {error: 'The check or benchmark modified tracked files'}
    if (diagnostic(diff)) throw new Error(diagnostic(diff))
    try { return {score: score(result.stdout, metric)} }
    catch (error) { return {error: error.message} }
  }
  async function candidate(best, history) {
    const path = worktree + '/' + target
    let offset = 0, source = '', version
    do {
      const page = completed(await (await ctx.call('files_read_text', {path, offset, limit: 1000})).wait())
      if (version && page.version !== version) throw new Error('Target changed during read')
      version = page.version
      source += page.content
      offset = page.next
    } while (offset !== undefined)
    const edit = completed(await (await ctx.call('propose', {goal, target, source, benchmark, ...(check && {check}), metric, direction, best, history})).wait())
    const {hypothesis, oldText, newText} = edit
    if (oldText === newText) return {hypothesis, status: 'discard', reason: 'No change'}
    const at = source.indexOf(oldText)
    if (at < 0) return {hypothesis, status: 'discard', reason: 'Proposed oldText did not match source'}
    if (source.indexOf(oldText, at + 1) >= 0) return {hypothesis, status: 'discard', reason: 'Proposed oldText matched multiple locations'}
    const lineStart = source.lastIndexOf('\n', at - 1) + 1
    let oldLines, newLines
    if (at + oldText.length === source.length && oldText.endsWith('\n')) {
      const prefix = source.slice(lineStart, at)
      oldLines = (prefix + oldText.replace(/\r?\n$/, '')).split(/\r?\n/)
      newLines = prefix || newText ? (prefix + newText.replace(/\r?\n$/, '')).split(/\r?\n/) : []
    } else {
      const nextBreak = source.indexOf('\n', at + oldText.length)
      let lineEnd = nextBreak < 0 ? source.length : nextBreak
      if (lineEnd > lineStart && source.charCodeAt(lineEnd - 1) === 13) lineEnd--
      oldLines = source.slice(lineStart, lineEnd).split(/\r?\n/)
      newLines = (source.slice(lineStart, at) + newText + source.slice(at + oldText.length, lineEnd)).split(/\r?\n/)
    }
    const patch = [
      '*** Begin Patch',
      `*** Update File: ${path} ${version}`,
      '@@',
      ...oldLines.map(line => '-' + line),
      ...newLines.map(line => '+' + line),
      '*** End Patch',
    ].join('\n')
    const edited = await (await ctx.call('files_edit', patch)).wait()
    if (edited.status === 'failed') return {hypothesis, status: 'discard', reason: JSON.stringify(edited.value).slice(0, 1600)}
    completed(edited)
    // Pin exactly the proposed file before running project code that can write into the checkout.
    await git(worktree, '-c', 'user.name=Berry Autoresearch', '-c', 'user.email=autoresearch@berry.invalid',
      'commit', '--no-gpg-sign', '-qm', hypothesis, '--', target)
    const commit = await git(worktree, 'rev-parse', 'HEAD')
    const measurement = await measure(commit)
    if (measurement.error) return {hypothesis, commit, status: 'failed', reason: measurement.error}
    const improved = direction === 'min' ? measurement.score < best.score : measurement.score > best.score
    return {hypothesis, commit, score: measurement.score, status: improved ? 'keep' : 'discard'}
  }
  if (await git('.', 'rev-parse', '--show-prefix')) throw new Error('Select the repository root as the runtime workspace')
  const start = await git('.', 'rev-parse', '--verify', 'HEAD^{commit}')
  const entry = await git('.', 'ls-tree', start, '--', target)
  if (!/^100(644|755) blob /.test(entry)) throw new Error('Expected a regular tracked file at ' + target)
  // A fresh checkout for every measurement prevents failed experiments and build products
  // from becoming inputs to the next one. Only the session branch records accepted work.
  const initial = await inCheckout(start, () => measure(start))
  if (initial.error) throw new Error('Baseline: ' + initial.error)
  const baseline = {commit: start, score: initial.score}
  await git('.', 'branch', branch, start)
  await ctx.io.write({branch, metric, baseline})
  let best = baseline
  const history = []
  for (let number = 1; number <= attempts; number++) {
    const trial = await inCheckout(best.commit, async () => {
      const result = await candidate(best, history)
      if (result.status === 'keep') await git('.', 'update-ref', 'refs/heads/' + branch, result.commit, best.commit)
      return result
    })
    if (trial.status === 'keep') best = {commit: trial.commit, score: trial.score}
    const record = {number, ...trial}
    history.push(record)
    await ctx.io.write(record)
  }
  return {branch, metric, direction, baseline, best, attempts: history}
}
