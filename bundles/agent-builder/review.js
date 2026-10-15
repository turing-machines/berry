const $ = id => document.getElementById(id)
const runs = new Map(), stages = new Set(['develop', 'verify', 'evaluate', 'conclude'])
const labels = {develop: 'Building', verify: 'Checking', evaluate: 'Reviewing results', conclude: 'Finishing', 'machine.package.select': 'Installing'}
const statuses = {passed: 'Passed', failed: 'Failed', not_observed: 'Not checked'}
let rootId, selectedWork, selectedCandidate, busy = false, timer, rendered, visible = true
const value = item => item?.complete === true ? item.value : undefined
const object = item => item && typeof item === 'object' && !Array.isArray(item)
function node(tag, text, className) {
  const element = document.createElement(tag)
  if (text !== undefined) element.textContent = String(text)
  if (className) element.className = className
  return element
}
function run(id) {
  if (!runs.has(id)) runs.set(id, {id, cursor: 0, more: true, positions: new Map()})
  return runs.get(id)
}
function accept(page) {
  const snapshot = page.events.findLast(item => item.type === 'ACTIVITY_SNAPSHOT' && item.activityType === 'execution' && item.metadata?.berry?.event === 'observation')?.content
  if (!snapshot?.executionId) throw Error('The observation has no execution snapshot')
  const current = run(snapshot.executionId)
  current.state = snapshot
  if (page.cursor >= current.cursor) {current.cursor = page.cursor; current.more = page.more}
  for (const child of snapshot.children) run(child.executionId)
  if (snapshot.previousExecutionId) run(snapshot.previousExecutionId)
  for (const event of page.events) {
    if (event.type === 'RUN_STARTED') current.started = event.timestamp
    if (event.type === 'ACTIVITY_SNAPSHOT' && event.activityType === 'execution.position' && event.metadata?.berry?.event === 'execution.advanced') current.positions.set(event.messageId, event.content)
    if (event.type === 'TOOL_CALL_START' && event.metadata?.berry?.childId) run(event.metadata.berry.childId)
  }
  return current
}
function candidates(work) {
  const result = new Map()
  const add = input => {
    if (!object(input?.candidate) || !Array.isArray(input.candidate.artifacts)) return
    const candidate = input.candidate
    // A repeated service or source report is still the same candidate.
    const key = JSON.stringify(candidate.artifacts.length ? candidate.artifacts : candidate)
    const held = result.get(key) ?? {key, candidate}
    if (object(input.observation) && Array.isArray(input.observation.coverage)) held.observation = input.observation
    result.set(key, held)
  }
  add(value(work.state?.input))
  for (const position of work.positions.values()) add(value(position.input))
  return [...result.values()]
}
function render() {
  const choices = [...runs.values()].filter(item => stages.has(item.state?.entry))
  choices.sort((a, b) => (a.started ?? 0) - (b.started ?? 0))
  const work = choices.at(-1), root = runs.get(rootId)
  if (selectedWork !== work?.id) {selectedWork = work?.id; selectedCandidate = undefined}
  if (!work) {
    $('phase').textContent = root?.state?.status === 'idle' ? 'Ready for a request' : 'Reading progress…'
    return
  }
  const all = candidates(work), selected = all.find(item => item.key === selectedCandidate) ?? all.at(-1)
  const candidate = selected?.candidate, observation = selected?.observation, terminal = value(work.state.outcome)
  const delivered = terminal?.status === 'completed' && object(terminal.content) && Array.isArray(terminal.content.agents) && typeof terminal.content.version === 'number'
  const complete = terminal?.status === 'completed' && (delivered || terminal.content?.done === true)
  const phase = work.state.position?.name ?? work.state.entry
  $('phase').textContent = terminal ? complete ? 'Complete' : 'Stopped' : labels[phase] ?? 'Working'
  $('phase').classList.toggle('working', !terminal)
  const report = terminal?.content
  $('summary').textContent = typeof report?.summary === 'string' ? report.summary : candidate?.summary ?? value(work.state.input)?.goal ?? 'Development in progress.'
  if (terminal && !complete) $('summary').textContent = typeof report === 'string' ? report
    : [report?.summary, ...(report?.problems ?? [])].filter(Boolean).join('\n') || 'It stopped before it finished. Nothing was installed.'
  $('installation').hidden = !delivered
  $('installation').textContent = delivered ? terminal.content.preparation === candidate?.selection?.root
    ? `Installed: ${terminal.content.agents.join(', ')}` : 'A later version was installed.' : ''
  $('versions').hidden = all.length < 2
  $('rounds').replaceChildren(...all.map((item, index) => {const option = node('option', `Version ${index + 1}`); option.value = item.key; return option}))
  if (selected) $('rounds').value = selected.key
  const rows = observation?.coverage ?? []
  // Checks belong to a candidate that is still on its way or was checked; a
  // build that stopped without either has nothing here to wait for.
  $('verification').hidden = !candidate || terminal && !complete && !rows.length
  $('counts').textContent = rows.length ? `${rows.filter(row => row.status === 'passed').length} passed · ${rows.filter(row => row.status === 'failed').length} failed · ${rows.filter(row => row.status === 'not_observed').length} not checked`
    : 'Waiting for independent checks.'
  const opened = new Set([...$('checks').querySelectorAll('details[open]')].map(element => element.dataset.requirement))
  $('checks').replaceChildren(...rows.map(row => {
    const item = node('details', undefined, row.status), summary = node('summary')
    item.dataset.requirement = row.requirement
    item.open = row.status === 'failed' || opened.has(row.requirement)
    summary.append(node('span', row.requirement), node('span', statuses[row.status] ?? row.status, 'status'))
    item.append(summary, node('p', row.evidence))
    return item
  }))
  $('limitations').replaceChildren(...[...new Set([...(candidate?.limitations ?? []), ...(observation?.limitations ?? [])])].map(text => node('p', text, 'limit')))
}
async function refresh() {
  if (busy || document.hidden || !visible) return
  busy = true
  try {
    // Keep the root cursor too; polling must not replay its first journal page.
    rootId = accept(await berryUI.events({after: runs.get(rootId)?.cursor ?? 0})).id
    for (let count = 0; count < 24; count++) {
      const pending = [...runs.values()].find(item => item.more)
      if (!pending) break
      accept(await berryUI.events({executionId: pending.id, after: pending.cursor}))
    }
    for (const current of [...runs.values()].filter(item => item.id !== rootId && !item.more && !item.state?.outcome).slice(-8))
      accept(await berryUI.events({executionId: current.id, after: current.cursor}))
    $('error').hidden = true
    const revision = JSON.stringify([...runs.values()].map(item => [item.id, item.cursor, item.more, item.state?.status, item.state?.position?.target, !!item.state?.outcome]))
    if (revision !== rendered) {render(); rendered = revision}
  } catch (error) { $('error').textContent = `${error.message} Saved results remain visible.`; $('error').hidden = false }
  finally {busy = false; clearTimeout(timer); if (visible) timer = setTimeout(refresh, 2500)}
}
$('rounds').onchange = () => {selectedCandidate = $('rounds').value; render()}
addEventListener('visibilitychange', () => {if (!document.hidden) refresh()})
new IntersectionObserver(entries => {
  visible = entries.some(entry => entry.isIntersecting)
  if (visible) refresh(); else clearTimeout(timer)
}).observe(document.documentElement)
await refresh()
