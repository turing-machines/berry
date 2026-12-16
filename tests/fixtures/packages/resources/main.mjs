import {table} from './table.mjs'

/**
 * Calculate a report from the immutable table packaged with this agent.
 * @returns {{items: number, total: number}}
 */
export function resource_report() {
  return {items: table.length, total: table.reduce((sum, row) => sum + row.amount, 0)}
}
