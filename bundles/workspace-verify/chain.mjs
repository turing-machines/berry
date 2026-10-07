// Positions in separate contexts: the unchanged workspace routine, an observer
// that did not do the work, a decision over the observer's findings, and one
// repair that receives only the task and those findings. A position that cannot
// finish inside the shared allowance leaves the earlier work in the workspace.
export async function solveObserveRepair(task, tools, decide) {
  const report = await tools.workspace_task(task)
  let findings
  try {
    findings = (await tools.observe_work({task, report: String(report)})).findings
    if (await decide({task, findings}) !== 'revise') return report
  } catch (error) {
    if (!error?.outcome) throw error
    return report
  }
  try {
    return await tools.workspace_task(`${task}\n\nA previous attempt at this task is already in the workspace. An independent check of it observed the following:\n${findings}\n\nRepair each requirement that the check found unmet, without discarding work that already meets the task. Observe each repaired requirement again after your change.`)
  } catch (error) {
    if (!error?.outcome) throw error
    return report
  }
}
