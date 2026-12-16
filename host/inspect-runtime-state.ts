import {HostStorage, type HostDatabase, type HistoryInspection} from './host-storage.ts'
import {Session} from '../runtime/control/session/session.ts'
import {packageLimits} from './package-limits.ts'
import {historyLimits, sessionLimits} from './execution-limits.ts'
import type {Logger} from '../utils/log.ts'

const inspectionBytes = historyLimits(packageLimits.valueBytes).valueBytes
type RuntimeInventory = {sessions: number; pendingSessions: number; uncertainCalls: number}

export async function inspectRuntimeState(runtimeId: string, database: HostDatabase, signal: AbortSignal, log?: Logger) {
  const {result, ...inventory} = await HostStorage.inspect(runtimeId, database, inspectionBytes, signal, readRuntimeState(signal), log)
  signal.throwIfAborted()
  return {...inventory, ...result}
}

export async function checkStoppedRuntimeState(database: string, signal: AbortSignal) {
  await HostStorage.inspectStopped(undefined, database, inspectionBytes, signal, readRuntimeState(signal))
  signal.throwIfAborted()
}

// Decode retained sessions from one fenced, read-only snapshot.
// Package deployments live strictly outside session History (in PackageRegistry).
function readRuntimeState(signal: AbortSignal): HistoryInspection<RuntimeInventory> {
  return async (history, sessionIds) => {
    let sessions = 0, pendingSessions = 0, uncertainCalls = 0
    const limits = sessionLimits(packageLimits.valueBytes)
    for (let after = ''; ;) {
      signal.throwIfAborted()
      const ids = await sessionIds(after, 64)
      if (!ids.length) break
      for (const id of ids) {
        const inspected = await Session.inspect(id, history, limits, signal)
        if (inspected.pendingLinkages.length) pendingSessions++
        uncertainCalls += inspected.uncertainCalls
        sessions++
      }
      after = ids.at(-1)!
    }
    return {sessions, pendingSessions, uncertainCalls}
  }
}
