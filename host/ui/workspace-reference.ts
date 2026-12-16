import {hasKeys, isObject} from '../../utils/object.ts'

export type WorkspaceReference = Readonly<{resource: string; path: string; session?: string}>

// A file link retains its original workspace and optional application scope.
export function readWorkspaceReference(value: unknown): WorkspaceReference | undefined {
  if (!isObject(value) || !hasKeys(value, ['resource', 'path'], ['session'])) return
  const id = (part: unknown) => typeof part === 'string' && /^[A-Za-z0-9._:/-]{1,512}$/.test(part)
  if (!id(value.resource) || typeof value.path !== 'string' || !value.path || value.path.length > 4096
    || /[\x00-\x1f\x7f]/.test(value.path) || value.session !== undefined && !id(value.session)) return
  return value as WorkspaceReference
}
