import {isMap, isScalar, LineCounter, parseDocument} from 'yaml'

// One authoring syntax for routine frontmatter, host configuration and model catalogs.
// Domain validation and immutable admission remain the caller's responsibility.
export function parseYaml(source: string, message: string,
  tags: Readonly<Record<string, (value: string) => unknown>> = {},
  locate?: (key: string, line: number, column: number) => void): unknown {
  const lines = locate && new LineCounter()
  const document = parseDocument(source, { ...(lines && {lineCounter: lines, prettyErrors: false}), version: '1.2', uniqueKeys: true, stringKeys: true, merge: false,
    customTags: Object.entries(tags).map(([tag, resolve]) => ({tag, resolve})) })
  const errors = [...document.errors, ...document.warnings].map(issue => {
    const position = lines?.linePos(issue.pos[0])
    // YAML reads an unquoted ": " inside a plain value as another mapping.
    return new Error(message + ': ' + issue.message + (issue.code === 'BLOCK_AS_IMPLICIT_KEY'
      ? '\nA plain value that contains a colon followed by a space is read as another mapping. Put the whole value in quotes or write it as a block scalar after | or >.' : ''),
    {cause: {code: issue.code, ...position}})
  })
  if (errors.length) throw new AggregateError(errors, errors.map(error => error.message).join('\n'))
  if (document.directives?.yaml.version !== '1.2') throw new Error(`${message}: expected YAML 1.2`)
  if (locate && lines && isMap(document.contents)) for (const {key} of document.contents.items) {
    if (isScalar(key) && typeof key.value === 'string' && key.range) {
      const {line, col} = lines.linePos(key.range[0])
      locate(key.value, line, col)
    }
  }
  return document.toJS({ maxAliasCount: 0 })
}
