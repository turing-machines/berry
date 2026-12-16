import {maxBatchEntries} from '../adapters/storage/acceptance.ts'
import {admissionLimits, checkpointCallCapacity, checkpointLimits, checkpointPorts} from '../runtime/control/session/checkpoint.ts'
import {runtimeDefaults} from '../runtime/config.ts'

// A durable local writer may be waiting for an OS flush shared with other processes.
export const sqliteWriterTimeoutMs = 25_000

export function sessionLimits(valueBytes: number) {
  // A host can reopen any grant it could have admitted with this storage format.
  return {calls: Number.MAX_SAFE_INTEGER, io: checkpointPorts(valueBytes), valueBytes, receipts: 1024, cleanupMs: 5000} as const
}

export function historyLimits(valueBytes: number) {return checkpointLimits(sessionLimits(valueBytes), checkpointCallCapacity(maxBatchEntries))}

// Both host assemblies grant the same call budget per input. Placement
// supplies resident capacity and the maximum size of values accepted by its host.
export function executionLimits(sessions: number, valueBytes: number, config = runtimeDefaults) {
  const maximum = sessionLimits(valueBytes)
  return {sessions, dispatches: config.dispatches, compaction: config.compaction, ...maximum, admission: admissionLimits(maximum, config)} as const
}
