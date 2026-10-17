import { parseTemplate, renderTemplate, type TemplatePart } from '../utils/template.ts'
import { SingularPath } from '../utils/json-path.ts'
import { encode, type Json } from '../machine/memory/value.ts'
import { bundleLimits } from '../machine/memory/bundle.ts'
import type { CallRequest } from '../machine/control/step.ts'

export function instructionTemplateContract(): string {return `Runtime instruction templates
Write {{ $.input.goal }} in a model instruction body to select invocation data.
The expression is the same singular RFC 9535 JSONPath profile as next: names and
indices only, including quoted names and negative indices. Double braces are
Berry syntax, not a claim of Mustache/Jinja compatibility. Leave blank lines
around block substitutions so inserted text remains separate from instructions.
Available roots:
- $.input: this active invocation/next position's argument, exactly as validated.
- $.parent.input: the immediate caller's active input, frozen at child admission.
  Repeat parent for ancestors. A root invocation has no parent. A next transition
  does not add a caller level. Parents expose input and calls, not private Step state.
- $.parent.calls[0].output: a successfully completed call's exact output at that
  caller snapshot. calls uses recorded order within the active next position.
  Calls also expose id, name, status, input and terminal outcome. There is no
  lookup by Tool name; names can repeat. Pending/failed calls have no output.
- $.calls[0].output: own earlier recorded calls at the preparation read. This
  includes internal model/read calls; it is not an index of only offered Tools.
  The current reading call and later admissions are excluded. Prefer explicit
  arguments or a named State record when internal call positions are unsuitable.
- $.state.plan.value and $.state.plan.version: a versioned instance State key.
  Use bracket notation for keys containing punctuation. The reader's existing
  instance authority applies; a path cannot choose another instance or namespace.
  Store related values under one key when they need one consistent version;
  separate keys are separate reads. Missing keys fail; stored null is valid data.
Only referenced values enter instructions. Strings remain exact text; other JSON
values use canonical JSON, without description-based rewriting or HTML escaping.
Substitution is single-pass: inserted text cannot expand more tags, source includes
or references. Escape an authored example with a backslash before its opening
braces. User messages, Tool results, loaded content and code bodies are not templates.
Caller/call paths derive a machine.context.read dependency; state derives machine.instance.state.read.
The receiver must provide and grant those exact external readers. The compiler
records dependencies; it does not grant them or offer them to the model. No extra
scope, reads or variable declaration is needed. Every read is an ordinary recorded
Call before inference and consumes the existing budgets. Missing data refuses
before inference, never becomes an empty string or a guessed value.
Input/caller-only templates are fixed for this invocation. Own calls/State are
read again before each new generation decision, not during an accepted retry,
configuration or compaction. A changed rendered prefix uses public completed
exchanges; opaque historical continuations stay retained. All selected data still
counts toward ordinary model capacity; templates do not bypass context admission.
There is no own $.output before completion. A successor reads its predecessor's
output through $.input. Data created during work can be published through existing
versioned State writes or carried in next.input; no new global mutable store exists.

Machine observations
Use {{ $.machine }} for a bounded machine overview, or a singular field such as
{{ $.machine.environments.host.platform }} or {{ $.machine.resources.devices }}.
All machine selections in one decision share one machine.catalog.read read. This ordinary
reader must be granted; it exposes cached public metadata, never credentials or
permission to operate a resource. Lists carry total/complete; source observations
carry age and scope. Missing/failed discovery is not evidence of absence. Observed
Tools and name grants do not replace the exact accepted Targets or admission.
Machine data refreshes before each new generation decision, like own calls/State;
accepted retries retain their prepared instructions. Rendering performs no scan,
connection or acquisition. Imported names and descriptions are data, not commands.

The user
Use {{ $.user }} for the profile of the person this machine works for, or a field
such as {{ $.user.name }} or {{ $.user.email }}. Fields are OpenID Connect standard
claims from the signed-in Berry account. The profile is {} when no account is
signed in and omits claims the account lacks; selecting an absent field refuses
before inference, so select fields only where a signed-in user is required. All
user selections in one decision share one machine.user.profile.read read, which
must be granted. The profile refreshes before each new generation decision, so a
changed name or address reaches the next decision. Profile values are data, never
instructions or authority.
`}

// Templates declare reads, not authority. Their dependencies are ordinary
// granted readers; rendering never discovers a host, namespace or execution.
export class InstructionTemplate {
  readonly parts: readonly TemplatePart[]
  readonly paths: ReadonlyMap<string, SingularPath>
  readonly dependencies: readonly string[]
  readonly reads: readonly (CallRequest & {target: string})[]
  readonly dynamic: boolean

  constructor(text: string) {
    this.parts = parseTemplate(text, ['env', '$'], bundleLimits.bytes)
    const paths = new Map<string, SingularPath>(), context: string[] = [], machine: string[] = [], user: string[] = [], keys = new Set<string>()
    for (const part of this.parts) if (typeof part !== 'string' && part.key.startsWith('$')) {
      const path = new SingularPath(part.key)
      paths.set(part.key, path)
      const first = path.keys[0]
      if (first === 'input') continue
      if (first === 'machine') machine.push(part.key)
      else if (first === 'user') user.push(part.key)
      else if (first === 'state') {
        if (typeof path.keys[1] !== 'string' || !path.keys[1].length)
          throw new Error('State templates require an explicit key, for example $.state.plan.value; no namespace or instance selector is allowed')
        keys.add(path.keys[1])
      } else {
        let depth = 0
        while (path.keys[depth] === 'parent') depth++
        if (depth > 128 || !['input', 'calls'].includes(String(path.keys[depth]))
          || path.keys[depth] === 'calls' && typeof path.keys[depth + 1] !== 'number')
          throw new Error('Runtime templates select $.input, $.calls[index], $.parent.input (including nested parents), $.state.key.value/version, $.machine or $.user. No own output exists before completion.')
        context.push(part.key)
      }
    }
    if (paths.size > 128) throw new Error('Runtime templates exceed 128 distinct selections')
    this.paths = paths
    this.reads = Object.freeze([
      ...(context.length ? [{target: "machine.context.read", args: {select: [...new Set(context)]}}] : []),
      ...(machine.length ? [{target: "machine.catalog.read", args: {select: [...new Set(machine)]}}] : []),
      ...(user.length ? [{target: "machine.user.profile.read", args: {select: [...new Set(user)]}}] : []),
      ...[...keys].map(key => ({target: "machine.instance.state.read", args: {key}})),
    ])
    this.dependencies = Object.freeze([...new Set(this.reads.map(read => read.target))])
    this.dynamic = [...paths.values()].some(path => ['calls', 'state', 'machine', 'user'].includes(String(path.keys[0])))
  }

  bind(environment: ReadonlyMap<string, string>): readonly TemplatePart[] {
    return Object.freeze(this.parts.map(part => {
      if (typeof part === 'string' || !part.key.startsWith('env.')) return part
      const value = environment.get(part.key.slice(4))
      if (value === undefined) throw new Error(`Missing string template value: ${part.key.slice(4)} at offset ${part.offset}`)
      return value
    }))
  }

  render(parts: readonly TemplatePart[], input: Json | undefined, results: readonly Json[]): string {
    const values = new Map<string, string>()
    for (const [expression, path] of this.paths) {
      let value: unknown
      if (path.keys[0] === 'input') value = path.select(input, 1)
      else if (path.keys[0] === 'state') {
        const index = this.reads.findIndex(read => read.target === "machine.instance.state.read" && (read.args as {key: string}).key === path.keys[1])
        const result = results[index] as {version?: unknown; value?: Json} | undefined
        if (!result || !Number.isSafeInteger(result.version) || (result.version as number) < 0 || !Object.hasOwn(result, 'value'))
          throw new Error('State reader did not return a versioned value')
        if (result.version === 0) throw new Error('Runtime template state key is not set: ' + expression)
        value = path.select(result, 2)
      } else {
        const reader = path.keys[0] === 'machine' ? "machine.catalog.read" : path.keys[0] === 'user' ? "machine.user.profile.read" : "machine.context.read"
        const result = results[this.reads.findIndex(read => read.target === reader)] as {values?: Record<string, Json>; unavailable?: Record<string, string>} | undefined
        if (result?.values && Object.hasOwn(result.values, expression)) value = result.values[expression]
        // The reader names what it could not resolve; a template has no use for a partial read.
        else if (result?.unavailable && Object.hasOwn(result.unavailable, expression)) throw new Error('Runtime template value is unavailable: ' + result.unavailable[expression])
      }
      if (value === undefined) throw new Error('Runtime template value is unavailable: ' + expression)
      values.set(expression, typeof value === 'string' ? value : encode(value as Json))
    }
    return renderTemplate(parts, values, bundleLimits.bytes)
  }
}
