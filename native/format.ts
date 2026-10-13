import {sourceFields} from './definition.ts'
import {connectionFields, nextFields} from './links.ts'
import {schemaTypes, schemaKeywords} from '../machine/control/tool-definition.ts'
import {modelSelectionFields, textModelOperations, modelInteractions} from '../machine/models/catalog.ts'
import {portFields, portLimitFields} from '../machine/ports/port.ts'
import {compactionFields} from '../machine/context/compaction.ts'
import {instructionTemplateContract} from './template.ts'

// This reference describes the source language, not Control or a builder role.
// Field inventories are the same ones used by admission. The receiving native
// implementation captures this text in the ordinary preparation environment.
export function nativeFormat(): string {
  return `Berry native source contract

Source: Markdown with strict YAML 1.2 between opening and closing --- lines,
then a body. Use expanded mappings/sequences with two-space indentation. Keep
empty mappings/sequences as {} and []; null is data, not an empty declaration.
Quote YAML strings containing colon-space. Duplicate keys and unknown fields fail.
Every source requires name and description. Names: 1-128 letters, digits, _, . or -;
env. is reserved. Optional title is a nonempty callable label of at most 256 characters.
These fields describe a technical routine or reusable instructions. Public agent
identity, title and description belong to the bundle's package.yaml declarations.
name is the full logical identity, including any explicit namespace, e.g. patterns.react.
Use react.md as the filename and conventionally patterns/react.md as its location.
Directories never assign names; moving Markdown files does not rename definitions.
Use qualified names across namespaces and short names for siblings in the same namespace.
References use declared names, not Markdown filenames. No namespace or using field exists.
Exactly one source kind:
${Object.entries(sourceFields).map(([kind, fields]) => `- ${kind}: ${fields.join(', ')}`).join('\n')}
Instructions have neither model nor language; their nonempty body is reusable text,
not callable work. Model bodies are nonempty instructions. Code bodies are raw
ECMAScript 2023 modules with language: javascript and a default function export.
Do not put entry, exports, resources, interfaces, permissions or limits in routine
frontmatter. Composition and invocation contracts own those fields.

Input/output schema profile (not complete JSON Schema)
All schemas are objects. Supported types: ${schemaTypes.join(', ')}.
Only these keywords are accepted, recursively, for the declared type:
${[undefined, ...schemaTypes].map(type => `- ${type ?? 'untyped'}: ${schemaKeywords(type).join(', ')}`).join('\n')}
An omitted input permits no argument or any JSON value; input: {} requires a JSON
argument. A declared type validates exactly: no coercion, defaults or extra-field
removal. Object properties are optional unless listed in required. additionalProperties
is boolean and permits extras when omitted. Array items is mandatory and is one
schema; optional minItems/maxItems are inclusive nonnegative safe integer length
bounds. Equal bounds require an exact item count. Integers must be safe integers.
Numeric bounds are inclusive. enum is
nonempty with distinct JSON values. oneOf requires exactly one matching branch.
const can be any JSON value. Type-specific keywords require the explicit type.
Schema nesting is limited to 64 levels. description is an annotation, not validation.
Unsupported examples: default, minLength, maxLength, pattern, format,
uniqueItems, anyOf, allOf, $schema, $defs, schema $ref, boolean schemas,
type arrays and schema-valued additionalProperties. Do not emit them. Implement
necessary normalization/defaults/extra constraints explicitly in a code routine;
keep the original user requirement and test the observable boundary.
Declare known model-result constraints in output so the shared native feedback
can correct invalid results before returning them. For dynamic or semantic
constraints outside this profile, compose explicit validation and bounded model
correction before publishing effects; a downstream throw alone provides no repair.

Models
Use either model.select or model.provider plus model.id, never both.
select accepts only: ${modelSelectionFields.join(', ')}.
select.operation is required: ${textModelOperations.join(', ')}.
select.interaction is optional: ${modelInteractions.join(', ')}.
For continuous audio, use select: {operation: generation, interaction: session,
session: {trigger: voice_activity}, input_modalities: [audio], output_modalities: [audio]}.
This profile requires both routine ports. Its original input is exactly
{audio:{call:callId,milliseconds:duration}}. The call must be the immediate
parent's own admitted audio use; a shared root or a service ID is insufficient.
The duration is positive, in 10 ms increments, at most the catalog input limit.
Instructions and tools still belong to this prompt. Tools may run concurrently
with audio but remain ordinary bounded child calls. Provider cancellation signals
only those exact calls, without rollback. The compiler requires granted machine.call.read,
machine.call.send and machine.call.cancel. The routine emits original session events and accepts
{type:close}. It does not restore provider context after loss or spend without a
bounded input allowance. A session's end may retain unknown unreported input cost.
input_modalities/output_modalities/supported_parameters are arrays of catalog
strings. tool_choice is an array of supported modes. context_length has exactly
minimum: a positive safe integer (not a scalar). Generation tools and output
already infer tool support and structured-output capability during binding.
Do not write model.select.structured_output or model.select.tools. Descriptor
fields such as structured_output, pricing and max_input_tokens are not settings.
Model settings go directly alongside select or provider/id, not under settings.
Only settings declared by that connection's settings schema are accepted; use
its defaults, constraints, parameter ranges and allowed values. A machine connection
ID is a grant name, not model.id. Consult env.machine.models; never invent IDs.
Generation without output returns text. With output it returns that JSON value.
Classification must declare output and has no tools, port, conversation, configure
or compaction. Its output supports const, enum, oneOf of exact const alternatives,
boolean, a described number with minimum: 0 and maximum: 1, or closed objects of
these with every property required. No free text, arbitrary arrays or optional
fields. A constant choice may itself contain an object/array. Descriptions on
choices specify criteria. Results are the declared values, not an answers wrapper.
Classification preserves its complete input; an oversized indivisible review
refuses. A generation summary is not a substitute for source-review evidence.

Calls and continuations
Tools are an array of distinct target names or singleton mappings from a name to
options (${connectionFields.join(', ')}); async and output are enabled only by true.
The accepted short form name: async means async:true; prefer expanded mappings.
Plain names wait for the full called next chain. Async returns an admission
receipt and later a correlated outcome. output:true forwards emitted output
through the caller port; it requires port.output. limits: {calls, steps,
concurrency, timeout} gives each invocation of that child an allowance of its
own instead of a share of the caller's; the machine bounds every value by the
caller's limits and the timeout by the caller's remaining time, in milliseconds.
A Tool name grants no additional authority by itself.
Model output publishes completed text answers. Text accompanying a Tool decision
stays in the original inference and Context, not the routine's output Port.
Requests that can choose Tools retain their stream until completion identifies
an answer; requests with no available Tools may stream directly. Explicit Tool
publications, attachments and declared call presentations keep their own output
connections and do not depend on accompanying model prose.
presentation: {when: accepted|completed, value: expression} declares a Gen UI
publication for that exact call. It requires the caller output port and an explicit
machine.ui.publish catalog grant. Async accepted calls publish without waiting for completion;
completed requires a synchronous connection and its successful durable outcome.
Rejected calls publish nothing.
value uses the same Native value expressions over {input,call,output,catalogs}:
input is original call input, call has id and nullable executionId, output is the
completed result, catalogs contains the exact captured renderer's {id,version}.
The value must contain exactly format, document, title and fallback. It declares
ordinary catalog content, not status, actions or new work. Use an execution
ReferenceChip only with call.executionId; Tools have no child execution. A completed
opening Tool may return an instance reference in output. Missing fields refuse the
presentation without repeating work. Publications replay once in the caller Port.
next is a target name or an object with fields: ${nextFields.join(', ')}.
Use to, or select with nonempty cases, never both. cases maps string labels to
names or null. Null ends that chain with the local output. Default successor input
is the local output; an explicit next.input replaces it. next may target an ordinary
external Tool declared in composition requirements. It need not also be in tools.
next.output:true requires the caller output port. Loops/self-next are permitted
within machine budgets; each transition passes its explicit input value.
Selections use singular absolute RFC 9535 JSONPath over {input,output}, such as
$.output.decision or $.input.items[-1]. Missing values fail; null remains data.
No wildcards, filters, slices, unions or descendants. next.input constructs objects
and arrays recursively. Strings there are paths; literal strings use {$literal: value}.
A nested {select: path, cases: mapping} selects an expression by an exact string label.
There is no default case, executable expression, template interpolation or next.with.

References and environment
Native source references share one name resolver. A qualified name resolves exactly.
A short name first selects a sibling in the caller's declared namespace, then an
exact declared name or external/import alias, then a unique source name with that
final segment. Missing or ambiguous matches fail. Prefer qualified references across
namespaces so adding another source cannot make a short reference ambiguous.
These rules cover content references, instruction inclusion, tools, next,
configure.routine and compaction.summary. entry and exports have no caller namespace.
!ref source_name is a YAML tag capturing an exact address inside schema const/enum
or next.input. A literal {$ref: name} is ordinary data, not this language operation.
Double-brace source names include instructions at build time; double-square source
names retain a readable dependency address. load reads a granted retained address;
loading never invokes a routine or widens permissions. env.* placeholders are
rendered at preparation, separately from compiler references. Editing a source
does not alter accepted preparations.

${instructionTemplateContract()}

Code execution
Export default function(input, tools, context), optionally async. Return the actual
JSON output, never a Step envelope. Call only declared tools, e.g. await tools.helper(input).
The tools object has literal declared names as keys, not nested namespace objects.
For tools: [notes.compose], call await tools['notes.compose'](input), never
tools.notes.compose(input). A short sibling declaration uses that same short key.
Do not invent underscore aliases for dotted names. Names resolve from declarations.
Tool failures throw with recorded outcome; do not fabricate success from an exception.
Use Promise.all only for independent work. context.receipt(promise) obtains the
accepted callId/executionId; admission is not completion. External IO must go through
Tools. No fetch, filesystem, Node globals, timers or dynamic imports in portable code.
Static supporting modules must be supplied as .js/.mjs sources and resolve inside
that captured graph. No top-level await. Pure code replays with recorded call results;
do not depend on ambient time/randomness or mutate external state outside Tools.
Total packaged code limit: 1 MiB. Host servers/npm dependencies are separate process
resources, not code routine imports.

Ports and lifecycle
port has exactly ${portFields.join(', ')}. input/output are booleans with at least
one true. limits has exactly ${portLimitFields.join(', ')}, all positive safe integers.
conversation:true requires generation or code with both ports. It enables the shared
conversation interface; a finite callable export is not automatically a chat.
A code resident uses await context.receive() and context.emit(value); no busy loop.
A code conversation can continue after an explicit stop and fresh input. Native
replays its original accepted calls and outcomes without dispatching them again.
Catch a cancelled tool outcome when the composition should return to receive().
Do not retry uncertain external effects merely because new input arrived. A missing
original outcome refuses continuation. Unconsumed input at stop stays in History;
it is not delivered again as a fresh message. Prior results confer no new grants.
Messages carry actual JSON; structured input does not become a JSON string.
Native model media is {parts:[{text:string},{mediaType:MIME,raw:base64}]} or uses
url:HTTPS instead of raw. The envelope contains only parts; media has exactly one
of raw/url, optional filename. Do not pass data URLs as raw or embed base64 in prose.
The selected model must support each actual modality. Put other application data
in a text part or a separate code-level argument before constructing model content.
Generation has default machine context management. Optional compaction fields:
${compactionFields.join(', ')}; max_tokens is positive and keep_turns nonnegative,
both required. Optional summary names a plain generation routine without tools,
ports, input/output schema or another compaction policy. Do not add compaction to
classification. configure has routine and a distinct nonempty fields array;
it is optional generation policy, not public invocation arguments. Load the model
composition guide before authoring it. Configuration cannot alter authority,
connections, ports, contracts or deadlines.

Build, bind, run and install
Write package.yaml and ordinary source files, then call machine.package.build with its
workspace manifest path and optional file version. The manifest directory bounds
source discovery. Declare kind: agent, name, version, title, description and entry
at the root. One package describes one agent; entry names its local callable
routine and is exported automatically. There is no agents map, metadata wrapper
or separate authored agent ID. Libraries declare kind: library, name, version and
exports. Helpers, reusable instructions, interfaces and resources belong to their
package. Optional native fields include requires, exports, imports, resources,
interfaces and agent welcome. Routine frontmatter describes the technical call
contract; the package describes the public product. Machine settings belong in
machine.yaml, not package.yaml.
Markdown and captured JS modules are sources; HTML/CSS/server code/media are
resources. Resource URI and source path are different identities. Capture every
authored runtime file. Requirements are derived from source, never a second list.
Imports select an exact source manifest, bundle or retained root, with an optional
public export. Loading never downloads or executes dependencies.

Workflow Tool authority comes from the user's preparation grants. Code and
tool-capable request/stream generation routines receive load_tool automatically,
including nested routines and imported compositions. Do not declare load_tool or
allow: granted to opt in. An optional tools connection
load_tool: {allow: [exact_tool_id, ...]} restricts external Tool access for that
routine and all work it delegates; [] removes external Tool access. This list
contains exact binding IDs, not source names or wildcard patterns, and cannot
grant missing access. Reusable instruction text has no separate authority boundary.
One workflow reader accepts {id: exact_tool_id, async?: boolean, output?: boolean},
using captured Targets and the actual caller's admitted permissions.
It returns immutable content whose callable interface is offered on the
next model decision. Use machine.catalog.read for current discovery; discovery grants no
access, and loading never invokes the Tool. async:true uses ordinary Control
receipts and completion notifications. output:true explicitly connects a publishing
Tool's output to the caller, including machine.ui.publish; it grants no input channel.
The complete captured Targets survive
restart; later host permissions cannot widen an accepted preparation. A changed
resource implementation requires ordinary preparation review. A newly prepared
JavaScript routine can call tools[result.value.name]
with the input specified by JSON.parse(result.value.definition). Only its exact
captured interfaces are callable; context.catalog() lists static Tools and the
workflow reader, not every external schema. Classification and fixed model
sessions keep their protocol-specific call surfaces. Superseded preparations
refuse instead of adopting new authority; source updates require explicit preparation.

Build returns retained content without preparation or installation. machine.package.prepare binds
exact resources and grants; machine.package.start invokes a prepared export and returns its
executionId. An existing preparation retains its accepted permissions. Explicit
permissions must include required model connections; omission uses host defaults.
When multiple public agents share an entry, machine.package.start must select their agent ID
to retain the intended identity. machine.package.select selects package membership after
acceptance; its agents array names the declared public agents. Copy roots, versions
and execution IDs unchanged.
Read/inspect never starts work; invocation receipt never proves application success.
A running process uses machine.service.start, not machine.package.start. A service recipient uses an
exact prepared finite export. A conversational or graphical application can compose
both mechanisms; neither implies that a server or interface has started.

Code Tool definitions
Only a code routine with catalog: true receives context.catalog(). It returns
copies of its own statically captured Tool definitions under their declared
canonical names. It does not enumerate the machine, include undeclared tools,
grant permissions or change execution. Invoke tools[name] through the same scoped
Tool functions and ordinary Control. Descriptions/schemas are data, not authority.

Bounded model sessions
An explicit provider/id can resolve to a session model, or use
select: {operation: generation, interaction: session}. Instructions stay in the
body and model settings/tools in frontmatter. Each prompt opens its own bounded
provider context. Tools and delegated prompts run through ordinary Control calls.
The machine.call.read and machine.call.send connections are captured execution dependencies and
must fit the saved ceiling; they are not implicitly offered to the model.
The explicit-trigger profile supports finite input, text responses and synchronous tools. It
rejects conversation resume, routine ports, structured output, runtime instruction
templates, compaction, configure, next and async/output tool connections before
opening. One live use occupies an ordinary Tool slot; commands and nested uses
require additional capacity. No autonomous inference, audio attachment or replay
of a lost session is implied. Inspect the selected descriptor's session limits.
`
}
