import {BerryDirectories} from '../adapters/discovery/berry-directories.ts'

// Local clients share the operator's chosen settings and signed account custody.
export function operatorDirectory(kind: 'data' | 'logs' | 'config' = 'data'): string {
  return new BerryDirectories()[kind]
}
