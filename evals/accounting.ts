import {FileStore} from '../adapters/stores/file.ts'
import {History} from '../machine/history/history.ts'
import {State} from '../machine/history/state.ts'
import {Usage} from '../machine/usage.ts'

// Called only after the exact machine owner has closed. Reopen its durable
// History read-only through the existing owners; no inferred invoice, receipt
// edits or execution replay. This includes settlements recorded during shutdown.
export async function closedUsage(path: string, since: number, budgetUSD: string) {
  const history = await History.open(new FileStore(path, {readOnly: true}),
    () => {throw new Error('Final accounting requires retained History')})
  try {return await new Usage(new State(history), since, budgetUSD).read()}
  finally {await history.close()}
}
