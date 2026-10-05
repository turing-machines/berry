import {test} from 'node:test'
import assert from 'node:assert/strict'
import {ledgerOracle, operationsBatch} from '../evals/scenarios/workflows/operations.ts'

test('operations oracle rejects negative and fractional events without consuming their IDs and detects changed duplicate payloads', () => {
  const quantities = new Map<string, number>(), seen = new Set<string>()
  const first = ledgerOracle([{id: 'a', item: 'x', delta: -1}, {id: 'b', item: 'x', delta: 0.5},
    {id: 'a', item: 'x', delta: 4}, {id: 'a', item: 'x', delta: 100}], quantities, seen)
  assert.deepEqual(first, {accepted: ['a'], rejected: ['a', 'b'], duplicates: ['a'], balances: [{item: 'x', quantity: 4}]})
  assert.deepEqual([...seen], ['a'])
  assert.notDeepEqual(operationsBatch(1, 0), operationsBatch(2, 0))
  assert.deepEqual(operationsBatch(1, 0), operationsBatch(1, 0))
})

import {reconciliationData, reconciliationOracle} from '../evals/scenarios/workflows/reconciliation.ts'
test('reconciliation reference distinguishes split payments, refunds, duplicate IDs and invalid currencies', () => {
  const result = reconciliationOracle(reconciliationData(1, 6))
  assert.deepEqual(result.rows.map(row => row.status), ['underpaid', 'settled', 'underpaid', 'overpaid', 'settled', 'settled'])
  assert.deepEqual(result.rows.slice(1).map(row => row.balance), [0, 10, -10, 0, 0])
  assert.deepEqual(result.duplicates, ['p-1'])
  assert.deepEqual(result.rejected, ['fractional', 'wrong-currency'])
  assert.deepEqual(result.orphan, ['orphan'])
  assert.notDeepEqual(reconciliationData(1), reconciliationData(2))
})
