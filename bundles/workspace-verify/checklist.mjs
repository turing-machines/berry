// Positions in separate contexts: the task's requirements listed before any
// work, the unchanged workspace routine given that list, an observer that
// receives the task and the list but no account of the work, an arbiter that
// confirms each item observed unmet from its evidence alone, and a repair that
// receives only the confirmed items. Code routes on the structured results.
// The loop is bounded by rounds; a position that cannot finish inside the shared
// allowance leaves the earlier work in the workspace.
const restated = 'Every item of this checklist must hold when you finish; it restates the explicit requirements of the task and adds none:'

// An item the observer did not report is not observed; an observation that
// reports nothing at all is repeated once before it counts.
async function observe(tools, task, items) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const {results} = await tools.observe_items({task, items})
    if (results.length === 0) continue
    const byId = new Map(results.map(result => [result.id, result]))
    return items.map(item => byId.get(item.id) ?? {id: item.id, status: 'NOT OBSERVED', evidence: 'The observer reported no result for this item.'})
  }
  return items.map(item => ({id: item.id, status: 'NOT OBSERVED', evidence: 'The observer reported no results.'}))
}

export async function solveWithChecklist(task, tools, rounds = 2) {
  let items
  try {
    items = (await tools.list_requirements({task})).items
  } catch (error) {
    if (!error?.outcome) throw error
    return tools.workspace_task(task)
  }
  const checklist = items.map(item => `${item.id}. ${item.requirement}`).join('\n')
  let report = await tools.workspace_task(`${task}\n\n${restated}\n${checklist}`)
  for (let round = 0; round < rounds; round++) {
    let confirmed
    try {
      const results = await observe(tools, task, items)
      const unmet = results.filter(result => result.status === 'UNMET')
      const verdicts = await Promise.all(unmet.map(result => {
        const item = items.find(candidate => candidate.id === result.id)
        return tools.arbitrate_item({task, requirement: item.requirement, check: item.check, evidence: result.evidence})
      }))
      confirmed = unmet.filter((result, index) => verdicts[index] === 'confirmed')
    } catch (error) {
      if (!error?.outcome) throw error
      return report
    }
    if (confirmed.length === 0) return report
    const findings = confirmed.map(result => {
      const item = items.find(candidate => candidate.id === result.id)
      return `${result.id}. ${item.requirement}\n   observed: ${result.evidence}`
    }).join('\n')
    try {
      report = await tools.workspace_task(`${task}\n\n${restated}\n${checklist}\n\nA previous attempt at this task is already in the workspace. An independent check of it observed these items unmet:\n${findings}\n\nRepair each of these items without discarding work that already meets the task. Observe each repaired item again after your change.`)
    } catch (error) {
      if (!error?.outcome) throw error
      return report
    }
  }
  return report
}
