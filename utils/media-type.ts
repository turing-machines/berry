const token = "[!#$%&'*+.^_`|~0-9A-Za-z-]+"
const essence = new RegExp(`^(${token})/(${token})`)
const parameter = new RegExp(`^(${token})=(${token}|"(?:[^"\\\\\\r\\n]|\\\\[\\t\\x20-\\xff])*")`)

// RFC 9110 media types: spelling is distinct from interpretation. Parsing does
// not rewrite retained content or drop parameters that may carry semantics.
export class MediaType {
  readonly type: string
  readonly subtype: string
  readonly essence: string
  readonly parameters: Readonly<Record<string, string>>

  get textual(): boolean {
    return this.type === 'text' || this.subtype === 'json' || this.subtype.endsWith('+json')
      || this.subtype === 'xml' || this.subtype.endsWith('+xml')
      || ['application/yaml', 'application/javascript'].includes(this.essence)
  }

  constructor(value: unknown, path = 'mediaType') {
    const fail = (reason: string): never => { throw new Error(`${path}: ${reason}. Expected a MIME type such as "text/html; charset=utf-8" or "image/png"`) }
    if (typeof value !== 'string' || /[^\t\x20-\xff]|\x7f/.test(value)) fail('invalid MIME characters or non-string value')
    let rest = (value as string).replace(/^[ \t]+|[ \t]+$/g, '')
    const head = essence.exec(rest)
    if (!head || head[1] === '*' || head[2] === '*') fail('expected a concrete type/subtype')
    this.type = head![1]!.toLowerCase()
    this.subtype = head![2]!.toLowerCase()
    this.essence = `${this.type}/${this.subtype}`
    rest = rest.slice(head![0].length)
    const parameters: Record<string, string> = Object.create(null)
    while (rest.length) {
      rest = rest.replace(/^[ \t]+/, '')
      if (!rest) break
      if (!rest.startsWith(';')) fail('expected a semicolon before MIME parameters')
      rest = rest.slice(1).replace(/^[ \t]+/, '')
      if (!rest || rest.startsWith(';')) continue
      const item = parameter.exec(rest)
      if (!item) fail('invalid MIME parameter; use name=value or name="quoted value"')
      const name = item![1]!.toLowerCase(), raw = item![2]!
      const decoded = raw.startsWith('"') ? raw.slice(1, -1).replace(/\\(.)/g, '$1') : raw
      if (Object.hasOwn(parameters, name)) fail(`duplicate MIME parameter ${JSON.stringify(name)}`)
      parameters[name] = decoded
      rest = rest.slice(item![0].length)
    }
    this.parameters = Object.freeze(parameters)
  }

  // Fetch parses the data URL's MIME header literally; only its body is URL
  // decoded. Escaping '+' here changed SVG into the unknown image/svg%2Bxml.
  // Some valid MIME values cannot survive a data URL at all. Refuse those at
  // this transport boundary instead of silently changing their meaning.
  dataURL(raw: string): string {
    const bare = new RegExp(`^${token}$`)
    const parameters = Object.entries(this.parameters).map(([key, value]) => `;${key}=${bare.test(value) ? value : '"' + value.replace(/["\\]/g, '\\$&') + '"'}`).join('')
    const header = this.essence + parameters
    if (/[#,?\x00-\x1f\x7f-\xff]/.test(header)) throw new Error('This MIME type requires a byte resource; a data URL cannot preserve its parameters')
    return `data:${header};base64,${raw}`
  }
}
