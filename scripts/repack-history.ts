import {repackHistory} from '../composition/history-repack.ts'
import {guardWorkload} from './workload.ts'
export {repackHistory} from '../composition/history-repack.ts'

if (import.meta.main) {
  await guardWorkload()
  if (process.argv.length !== 4) throw new Error('Usage: node scripts/repack-history.ts SOURCE.sqlite NEW.sqlite')
  console.log(JSON.stringify(await repackHistory(process.argv[2]!, process.argv[3]!), null, 2))
}
