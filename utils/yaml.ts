import { parseDocument } from 'yaml'

// One authoring syntax for routine frontmatter, assemblies and model catalogs.
// Domain validation and immutable admission remain the caller's responsibility.
export function parseYaml(source: string, message: string): unknown {
  const document = parseDocument(source, { version: '1.2', uniqueKeys: true, stringKeys: true, merge: false })
  if (document.errors.length || document.warnings.length || document.directives?.yaml.version !== '1.2') throw new Error(message)
  return document.toJS({ maxAliasCount: 0 })
}
