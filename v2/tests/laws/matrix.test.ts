import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import test from 'node:test'

type Witness = Readonly<{ file: string; title: string }>
type Law = Readonly<{ law: number; witnesses: readonly Witness[] }>

const laws: readonly Law[] = [
  law(1, ['tests/laws/core.test.ts', 'canonical JSON ignores object insertion order and rejects mutable byte aliases']),
  law(2, ['tests/contracts/storage.test.ts', 'RecordStore rejects a known typed reference that is not a direct parent']),
  law(3, ['tests/contracts/storage.test.ts', 'FileBlobs copies bytes, deduplicates IDs and verifies reads']),
  law(4, ['tests/contracts/storage.test.ts', 'FileRecords atomically applies exact Ref results, Head changes and stable snapshots']),
  law(5, ['tests/contracts/storage.test.ts', 'BindingView folds only a contract-valid sys_bind result on first-parent history']),
  law(6, ['tests/laws/core.test.ts', 'known payload references become ordered direct parents with exact deduplication']),
  law(7, ['tests/scenarios/races.test.ts', 'a Step resolves a Ref from its captured snapshot, never from a concurrent rebind']),
  law(8, ['tests/contracts/storage.test.ts', 'a failed RecordCommit exposes no blocks, Ref applications or Head changes'], ['tests/scenarios/races.test.ts', 'two FileRecords instances racing the same Head CAS produce one complete winner']),
  law(9, ['tests/scenarios/races.test.ts', 'late provider completion cannot advance a Head after an interrupt epoch fence'], ['tests/scenarios/process.test.ts', 'sys_exec, sys_stdin and sys_stop use one ProcessId and never create a Computer Head']),
  law(10, ['tests/scenarios/races.test.ts', 'enqueue during a running Step remains as FIFO tail for the next captured pass'], ['tests/scenarios/races.test.ts', 'a second message during streaming wakes a replacement Step after fencing the first']),
  law(11, ['tests/scenarios/machine.test.ts', 'interrupt persists the epoch fence and terminalizes an unfinished pure call'], ['tests/scenarios/systools.test.ts', 'self sys_close commits once, fences the Head and terminalizes only later calls'], ['tests/scenarios/races.test.ts', 'interrupting an LLM-backed user tool closes its temporary Head and fences late output'], ['tests/scenarios/races.test.ts', 'new admitted message atomically queues input and fences the running Step']),
  law(12, ['tests/scenarios/media.test.ts', 'generated media bytes become one durable descriptor referenced by the assistant'], ['tests/scenarios/machine.test.ts', 'Machine lands FIFO input, pins default assistant, applies sys_ref and continues after its result']),
  law(13, ['tests/scenarios/user-tools.test.ts', 'an LLM-backed user tool creates one temporary Head and merges its tip into the result'], ['tests/scenarios/user-tools.test.ts', 'a Computer-backed user tool creates no Head and preserves repeated equal output occurrences'], ['tests/scenarios/user-tools.test.ts', 'an assistant implementation can be named, bound and invoked as a native user tool']),
  law(14, ['tests/scenarios/systools.test.ts', 'the initial waist contains exactly nine orthogonal systool contracts'], ['tests/scenarios/systools.test.ts', 'systool requirements hide Computer operations when composition supplies no Computer'], ['tests/scenarios/seed.test.ts', 'a file seed cannot expose Computer-backed user tools without Computer authority'], ['tests/scenarios/systools.test.ts', 'a call that fails admission remains pinned as inert targets null and settles as a fault'], ['tests/scenarios/recovery.test.ts', 'recovery preserves the exact fault of an inert call that failed admission']),
  law(15, ['tests/laws/context.test.ts', 'Window never exposes a tool result without its call'], ['tests/scenarios/seed.test.ts', 'a new Machine boots entirely from a custom seed folder in canonical path order']),
  law(16, ['tests/laws/context.test.ts', 'context hydrates selected media but leaves the same historical reference as a descriptor'], ['tests/contracts/openrouter.test.ts', 'OpenRouter projects hydrated audio and PDF through their native provider parts'], ['tests/contracts/openrouter.test.ts', 'OpenRouter groups one emitted call batch before its ordered results'], ['tests/contracts/openrouter.test.ts', 'OpenRouter bounds a stalled provider stream with a precise timeout fault'], ['tests/laws/program.test.ts', 'ACI projects raw and singly fenced shebang content with optional prose to the same program'], ['tests/laws/program.test.ts', 'program projection never rewrites the immutable assistant block']),
  law(17, ['tests/contracts/process-session.test.ts', 'ProcessSession is the sole ordered drain and preserves repeated equal frames'], ['tests/scenarios/user-tools.test.ts', 'a Computer-backed user tool creates no Head and preserves repeated equal output occurrences'], ['tests/contracts/storage.test.ts', 'RecordStore transports process records structurally without interpreting execution policy']),
  law(18, ['tests/contracts/process-session.test.ts', 'ProcessSession stop closes stdin, waits, escalates and records the observed exit'], ['tests/contracts/process-session.test.ts', 'ProcessSession still escalates when closing stdin fails'], ['tests/scenarios/recovery.test.ts', 'recovery records lost for an unrecoverable persistent process and never fabricates exit']),
  law(19, ['tests/scenarios/recovery.test.ts', 'recovery terminalizes a committed pure call before any later LLM pass'], ['tests/scenarios/recovery.test.ts', 'recovery settles a committed stop from its durable exit without replaying Computer'], ['tests/scenarios/recovery.test.ts', 'recovery marks an unreconciled Computer call indeterminate and never replays it'], ['tests/contracts/storage.test.ts', 'RecordStore rejects a second tool result on the invoking trajectory'], ['tests/scenarios/races.test.ts', 'two stores racing one tool call commit exactly one terminal result']),
  law(20, ['tests/scenarios/machine.test.ts', 'Machine lands FIFO input, pins default assistant, applies sys_ref and continues after its result'], ['tests/laws/context.test.ts', 'ACI derives the execution consequence of a successful tool binding']),
  law(21, ['tests/scenarios/user-tools.test.ts', 'independent user tools fan out but their results land in emission order']),
  law(22, ['tests/scenarios/compaction.test.ts', 'compaction is only Ref plus Prefix and Window bindings, with the summary projected once'], ['tests/scenarios/systools.test.ts', 'sys_run followed by sys_send in one output creates one LLM Head and delivers FIFO input']),
  law(23, ['tests/scenarios/systools.test.ts', 'a call that fails admission remains pinned as inert targets null and settles as a fault']),
  law(24, ['tests/contracts/process-session.test.ts', 'ProcessSession is the sole ordered drain and preserves repeated equal frames']),
]

test('all 24 architecture laws have named executable witnesses', async () => {
  assert.deepEqual(laws.map((entry) => entry.law), Array.from({ length: 24 }, (_, index) => index + 1))
  const root = resolve(import.meta.dirname, '../..')
  for (const entry of laws) {
    assert.ok(entry.witnesses.length > 0, `law ${entry.law} has no witness`)
    for (const witness of entry.witnesses) {
      const source = await readFile(resolve(root, witness.file), 'utf8')
      assert.ok(source.includes(`test('${witness.title}'`), `law ${entry.law} witness is missing: ${witness.title}`)
    }
  }
})

function law(lawNumber: number, ...witnesses: Array<readonly [string, string]>): Law {
  return Object.freeze({
    law: lawNumber,
    witnesses: Object.freeze(witnesses.map(([file, title]) => Object.freeze({ file, title }))),
  })
}
