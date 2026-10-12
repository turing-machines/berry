import type {Target} from './call.ts'

export type CallablePresentation = Readonly<{
  category: 'platform' | 'components' | 'models' | 'compositions' | 'internal'
  group: string
  kind: Target['kind']
}>

// Presentation of the declared callable surface, never a permission resolver.
// Canonical platform and component names expose their existing owner. Models
// are classified by their descriptor at the catalog, not inferred from names.
export function callablePresentation(target: Target): CallablePresentation {
  const parts = target.id.split('.')
  return {kind: target.kind, ...(target.definition.visibility === 'contextual'
    ? {category: 'internal' as const, group: parts.slice(0, -1).join('.') || target.id}
    : parts[0] === 'machine' ? {category: 'platform' as const, group: parts.slice(1, -1).join('.')}
    : target.kind === 'step' ? {category: 'compositions' as const, group: 'Unpackaged'}
    : {category: 'components' as const, group: parts.slice(0, -1).join('.') || target.id})}
}
