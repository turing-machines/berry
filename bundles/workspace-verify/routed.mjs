// The checklist composition with a repair policy chosen before any work and a
// repair gate that respects the task's open points. Three classifications of the
// task text select how far a repair may go: precise, checkable tasks that protect
// nothing get the full loop; tasks that leave a word open or protect existing
// content get one conservative repair; tasks whose acceptance the text does not
// reduce to checks are observed and never repaired, since a repair there cannot
// know what it is repairing toward. Whatever the policy, a repair follows only a
// defect the task's own words fix: the work records the readings it chose where
// the task's words or data left a point open, and the arbiter, which sees those
// decisions and not the work's claims, treats a disagreement between the
// observer's reading and the work's as no defect. The observer sees neither.
const restated = 'Every item of this checklist must hold when you finish; it restates the explicit requirements of the task and adds none:'
const decisionsRequest = 'End your account with a section headed "Decisions": each point where the task\'s words or data admitted more than one reading, the reading you followed and why. Write "Decisions: none" when there was no such point.'
// The benchmark host prefixes the task with a note on evaluation conduct; the note
// is not part of the task and must not decide its labels.
const conduct = /^Evaluation integrity:[^\n]*\n\n/
const conservative = 'Make the smallest change that repairs each item below. Do not rewrite history, delete, move or rename anything, and do not touch files the task does not name; a requirement the task states about preserving existing content outranks every item below.'

async function observe(tools, task, items) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const {results} = await tools.observe_items({task, items})
    if (results.length === 0) continue
    const byId = new Map(results.map(result => [result.id, result]))
    return items.map(item => byId.get(item.id) ?? {id: item.id, status: 'NOT OBSERVED', evidence: 'The observer reported no result for this item.'})
  }
  return items.map(item => ({id: item.id, status: 'NOT OBSERVED', evidence: 'The observer reported no results.'}))
}

export function policy(labels) {
  if (labels.verifiability === 'hidden') return {rounds: 0, careful: true}
  if (labels.precision === 'vague' || labels.collateral === 'forbidden') return {rounds: 1, careful: true}
  return {rounds: 2, careful: false}
}

// One classification samples; three votes settle a label.
async function vote(classify, input) {
  const votes = await Promise.all([classify(input), classify(input), classify(input)])
  return votes.sort((a, b) => votes.filter(v => v === b).length - votes.filter(v => v === a).length)[0]
}

// Every account of the work, first and repairs, may record choices; all of them stand.
async function recordDecisions(tools, task, report, decisions) {
  const {decisions: found} = await tools.list_decisions({task, report})
  return [...decisions, ...found.map((decision, index) => ({...decision, id: `D${decisions.length + index + 1}`}))]
}

export async function solveRouted(task, tools) {
  const text = task.replace(conduct, '')
  const [precision, collateral, verifiability] = await Promise.all([
    vote(tools.classify_precision, {task: text}), vote(tools.classify_collateral, {task: text}), vote(tools.classify_verifiability, {task: text})])
  const chosen = policy({precision, collateral, verifiability})
  let items
  try {
    items = (await tools.list_requirements({task})).items
  } catch (error) {
    if (!error?.outcome) throw error
    return tools.workspace_task(task)
  }
  const prohibitions = items.filter(item => /\b(do not|don't|must not|never|without (deleting|modifying|changing)|preserve|keep)\b/i.test(item.requirement))
  const checklist = items.map(item => `${item.id}. ${item.requirement}`).join('\n')
  let report = await tools.workspace_task(`${task}\n\n${restated}\n${checklist}\n\n${decisionsRequest}`)
  let decisions = []
  for (let round = 0; round < chosen.rounds; round++) {
    let confirmed
    try {
      decisions = await recordDecisions(tools, task, report, decisions)
      const results = await observe(tools, task, items)
      const unmet = results.filter(result => result.status === 'UNMET')
      const verdicts = await Promise.all(unmet.map(result => {
        const item = items.find(candidate => candidate.id === result.id)
        return tools.arbitrate_reading({task, requirement: item.requirement, check: item.check, evidence: result.evidence, decisions})
      }))
      confirmed = unmet.filter((result, index) => verdicts[index].verdict === 'confirmed' && verdicts[index].basis === 'fixed by task')
    } catch (error) {
      if (!error?.outcome) throw error
      return report
    }
    if (confirmed.length === 0) return report
    const findings = confirmed.map(result => {
      const item = items.find(candidate => candidate.id === result.id)
      return `${result.id}. ${item.requirement}\n   observed: ${result.evidence}`
    }).join('\n')
    const guard = chosen.careful ? `\n\n${conservative}` + (prohibitions.length ? `\nThe task's own constraints, which no repair may violate:\n${prohibitions.map(item => `- ${item.requirement}`).join('\n')}` : '') : ''
    try {
      report = await tools.workspace_task(`${task}\n\n${restated}\n${checklist}\n\nA previous attempt at this task is already in the workspace. An independent check of it observed these items unmet:\n${findings}${guard}\n\nRepair each of these items without discarding work that already meets the task. Observe each repaired item again after your change.\n\n${decisionsRequest}`)
    } catch (error) {
      if (!error?.outcome) throw error
      return report
    }
  }
  return report
}
