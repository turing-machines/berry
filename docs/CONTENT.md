# Addressed content and native context

Date: 2026-09-26. Status: implemented for explicit finite content graphs.

Content has an address independently of how a caller uses it. A routine can be
invoked as a child execution or read as content; reading never starts its model
or JavaScript body. A skill is a product role for reusable guidance, not a
separate source kind, activation registry, or execution contract.

## Read boundary

`Machine.value(address)` reads one immutable value through History's asynchronous
storage boundary. The model-facing `load` Tool uses the same addressed-value law
within an explicitly injected graph. `machine/content.ts` owns the allowed
closure, exact reads, and Tool binding; it interprets no native source format.
Knowing a valid address outside that closure does not authorize a read.

```json
{"from":"sha256:CONTENT_DIGEST"}
```

The digest stands for a full address obtained from the machine. A successful
result is `{address, value, retain: true}`. `value` is the exact addressed JSON:
text, structured data, references, a compiled routine, or a composition root.
Reading a reference-containing value does not recursively display all its
children. Each referenced value can be read explicitly.

The optional `retain: false` reads the value but removes its reference from
subsequent native model requests. The read itself and its result remain in
history and may still appear in the selected transcript. This is context
selection, not deletion, cancellation, permission revocation, or unloading code.

Native loading currently injects the built composition closure, including its
explicit imports and resources. It does not expose the machine's entire history,
other installations, credentials, host files, or arbitrary network locations.
The generic Tool can be composed over another explicit graph; automatic extension
of a running execution's readable scope is not implemented. Bindings reconstruct
from retained content on restart. No alternate storage or mutable catalog is added.

`read_resource` remains the URI and media-decoding interface to packaged files.
`load` returns their underlying addressed JSON representation; it does not guess
MIME types or silently turn base64 into a different value. Loading an installation
still materializes its closure; reads return whole values. Large-content paging
and lazy binding remain separate work.

## Sources and interfaces

A model or code routine declares `tools: [load]`. A model routine can discover
other content through the existing metadata references:

```markdown
---
name: main
description: Use the referenced report instructions.
model: {select: {operation: generation}}
tools: [load]
---
Load the following routine by address, then follow its instructions.
[[guide]]
```

`[[guide]]` renders the existing name, description, and immutable address. It
retains a real content edge. It can select a local definition or a public import
alias. There is no `skills` declaration. `{{guide}}` remains local source-body
inclusion; it does not inherit tools or perform a read.

The referenced definition may have a model, JavaScript, or only instructions.
All are ordinary stored values. An instruction-only definition may declare tools
without becoming callable. Reading presents the definition's declared tools;
it neither executes its body nor exposes the definition itself as a new callable.
Invocation still requires an admitted Step or Tool call.

`routines/content.ts` interprets read native definitions for model presentation.
Each retained value is supplied as labeled user content, with the callable
interfaces that are both declared by that definition and included in the bound
routine's permissions. Control still checks each call against the execution's
actual grants, including any further restriction at start. Loading does not
replace the caller's system instructions or promote
arbitrary read text into a higher instruction role.

Interfaces bind within the definition's owning composition. Imported descriptions
retain their private routines and resource scopes. Generated names
`tool_<target-hash-prefix>` provide provider-compatible labels for loaded
interfaces. The machine Target and recorded call identity remain unchanged.
The presented schema supplies the actual local name; source strings are not
rewritten to pretend that logical names are provider identities. Ambiguous
bindings are rejected rather than resolved by ordering.

Imported readers retain their own graph boundary. Their successful receipts
follow the same context path, identified by exact bound reader identity rather
than a tool name or a result that merely resembles a load receipt. Transitive
content references participate in dependency calculation before execution.

Potential callable dependencies of explicit source references are calculated at
binding time for routines that declare `load`. They are checked against the
receiving grant through the existing composition rules. Reading an additional
descriptor by address can reveal its data without making its ungranted tools
available. Content reachability, interface presentation, and authority remain
different relationships.

## State, concurrency, and recovery

Context owns optional retained `$ref` values alongside its transcript and window
selection. These references apply to all content, not only instructions. A read
does not mutate shared bindings or another execution's context.

After the complete model call batch has terminal outcomes, the routine applies
successful load results in request order. Requests already accepted keep their
original targets and grants. A load and a newly disclosed tool call cannot be
issued in the same dependent batch: the response is checked against the tools
previously offered before any of its calls dispatch. Once disclosed, calls use
ordinary Control fanout and shared limits.

Window compaction preserves explicitly retained content references. Release
removes their current presentation and any interfaces not otherwise offered.
Restart and continuation of an unchanged conversation preserve the references.
A new execution starts with none. Explicit replacement of the conversation's
composition clears the selection before using the new graph, while preserving
historical reads and accepted calls.

Prepared requests, retained references and consumed results cross the existing
durable Step boundary together. Commit failure or lost acknowledgement does not
produce a second accepted read. Lost dispatch results still use ordinary uncertain
call recovery; this contract adds no automatic retry policy.

Changed context signals the existing provider compatibility check. Opaque
reasoning that an adapter cannot replay under a changed context fails before
another provider request. No hidden stripping of provider continuation is added.

## Examples and verification

The [entry](../bundles/loading/main.md) reads a [model routine](../bundles/loading/guide.md)
and calls its JavaScript report interface. The description can also be invoked
as an ordinary model routine. The [assembly](../assemblies/loading.yaml) includes
the immutable table used by its private [code routine](../bundles/resources/main.md).

```sh
npm run cli -- run /tmp/berry-loading.sqlite 'Calculate the report' --assembly assemblies/loading.yaml
npm run test:content
```

The live witness requires an OpenRouter credential in the environment or optional
root `.env`, uses temporary machine state, and allows at most five provider
attempts. It builds and installs a library, imports its public routine into a
separate agent through development Tools, then checks load, parallel report calls,
exact output, reopening, and history restoration.

On 2026-09-26 it passed with three provider requests and result
`{items: 2, total: 15}`. Reading the guide did not invoke its model. Reopening
SQLite and restoring the exported history both reproduced the same bundle bytes
without further inference. Artifacts: `/tmp/berry-content-live-NbJM7k/`.

[Controlled witnesses](../tests/content-loading.test.ts) cover ordinary data,
scope rejection, instruction-only libraries, dual use of a routine, compaction, denied interfaces, release,
batch ordering, commit failure, imported private code, revisions, receiving
machines and conversation continuation. These results establish the bounded
native path, not arbitrary skill-directory compatibility or model quality.
