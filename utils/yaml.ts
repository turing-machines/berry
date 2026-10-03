import { parseDocument } from 'yaml'

// One authoring syntax for routine frontmatter, assemblies and model catalogs.
// Domain validation and immutable admission remain the caller's responsibility.
export function parseYaml(source: string, message: string,
  tags: Readonly<Record<string, (value: string) => unknown>> = {}): unknown {
  const document = parseDocument(source, { version: '1.2', uniqueKeys: true, stringKeys: true, merge: false,
    customTags: Object.entries(tags).map(([tag, resolve]) => ({tag, resolve})) })
  const issue = document.errors[0] ?? document.warnings[0]
  // The library reports an unquoted ": " inside a plain value as a nested mapping.
  if (issue) throw new Error(`${message}: ${issue.message}${issue.code === 'BLOCK_AS_IMPLICIT_KEY'
    ? '\nA plain value that contains a colon followed by a space is read as another mapping. Put the whole value in quotes or write it as a block scalar after | or >; if a key was meant, give it its own line at the indentation of its siblings.' : ''}`)
  if (document.directives?.yaml.version !== '1.2') throw new Error(`${message}: expected YAML 1.2`)
  return document.toJS({ maxAliasCount: 0 })
}
