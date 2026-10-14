import {Code} from '../platform/code'
import {Prose} from '../platform/prose'

/** Common passive result view. Raw JSON and code never become authored UI. */
export function Value({value}: {value: unknown}) {
  if (typeof value === 'string') return <Prose text={value} />
  if (value === undefined) return null
  return <Code text={JSON.stringify(value, null, 2) ?? String(value)} language="json" />
}
