import {hasKeys, isObject} from '../../utils/object.ts'

export type PackageProgress = Readonly<{stage: 'preparing' | 'downloading' | 'installing' | 'starting'; completed?: number; total?: number}>

// Progress crosses a process boundary. Retain only measured byte counts;
// a partial line or a malformed report must never acknowledge installation.
export function readPackageProgress(value: unknown): PackageProgress {
  if (!isObject(value) || !hasKeys(value, ['stage'], ['completed', 'total'])
    || value.stage !== 'preparing' && value.stage !== 'downloading' && value.stage !== 'installing' && value.stage !== 'starting')
    throw new Error('Invalid package progress')
  const {stage, completed, total} = value
  if (completed !== undefined && (typeof completed !== 'number' || !Number.isSafeInteger(completed) || completed < 0)
    || total !== undefined && (typeof total !== 'number' || !Number.isSafeInteger(total) || total < 0)
    || completed !== undefined && total !== undefined && completed > total) throw new Error('Invalid package progress byte count')
  return {stage, ...(completed !== undefined && {completed}), ...(total !== undefined && {total})}
}
