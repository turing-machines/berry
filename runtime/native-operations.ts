import {contextListOperation, contextOperation} from './context/read.ts'
import {stateOperations} from './history/state-operations.ts'
import {accessOperations} from './control/access-operations.ts'
import {executionOperations} from './control/execution-operations.ts'
import {toolId} from './linking/contract.ts'

const operations = [...stateOperations, ...accessOperations, contextOperation, contextListOperation, ...executionOperations]

for (const {id} of operations) toolId(id)

// A package imports a native operation by its immutable requirement address.
// Both host assemblies resolve that address against the compiler's catalog.
export const nativeOperations: ReadonlyMap<string, typeof operations[number]> = new Map(
  operations.map(operation => [operation.requirement.ref, operation]),
)
if (nativeOperations.size !== operations.length) throw new Error('Duplicate native operation requirement')
