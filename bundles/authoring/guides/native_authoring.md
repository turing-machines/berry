---
name: native_authoring
description: The exact receiving native language contract and checked authoring examples.
---
The following reference comes from the receiving implementation, including the
same field inventories used by admission. Use it before writing or assessing
native sources. It describes supported behavior; familiar syntax from another
language, JSON Schema implementation or provider is not implicitly available.

{{env.native.format}}

Use the exact offered Tool schemas for invocation arguments. The machine Tool
catalog below describes resources available under this preparation's grants;
it does not make undeclared Tools callable in a routine. Declare dependencies
and use the actual definition of each Tool. Never infer an API from its name.
Generated applications use granted Berry model routines, not direct provider
credentials or the owner API token.

Create one manifest.yaml beside each application's or library's sources. Its
directory bounds source discovery; no main.md is required. An agent package
declares its distribution name/version and an agents map:

```yaml
package: {name: example/notebook, version: "1"}
agents:
  notebook:
    title: Notebook
    description: Organize notes and answer questions about them.
    entry: converse
```

The map key is the stable public agent ID. title and description are its product
metadata; entry names a local callable routine by frontmatter name, independent
of its filename. Routine frontmatter describes that technical callable contract,
not the agent's product identity. Several agents may share one routine. Changing
the routine name need not change the public agent ID.

Agents' entries are public callable exports automatically. The optional exports
list exposes additional reusable definitions without listing them as agents;
other helpers stay private. Omit agents for a library or data package. A package
may combine agents, library exports, skills and retained resources. Source links
determine the retained routine closure. There is no root entry field.

Optional manifest fields:

- imports: a list of `{name, manifest, export}`, `{name, bundle, export}` or
  `{name, root, export}`. Supply exactly one of manifest (another source manifest),
  bundle (a bundle file), or root (exact retained content/prepared identity).
  Omit export to capture opaque content such as a directory snapshot; use !ref
  with its declared name. With export, name aliases that exact public definition.
  Source imports compile recursively; cycles are refused and nothing is executed.
- resources: `{uri, mimeType, path}` records capturing exact file bytes. Paths are
  relative to the manifest. URI labels the retained resource; it does not fetch it.
- interfaces: existing InterfaceOffer records. Follow the application guide and
  actual interface contract; do not duplicate Conversation UI or service views.
- package: `{name, version, description}` distribution metadata; name and version
  are required when present. Agent declarations require package metadata; library
  metadata remains optional. Product agent descriptions belong in agents.

Call build_agent with `{manifest: "app/manifest.yaml"}` after writing the files.
Optional version checks the manifest file version. There are no inline sources,
routines, requirements, models or permissions arguments. Tool requirements are
derived against the receiving build catalog. Unknown names fail compilation;
neither an import nor successful compilation grants execution permissions.
The same manifest is used by CLI build and by host assembly installations.
Launch processes and connect ports in ordinary routines; there are no manifest
installation hooks, service startup lists or a second workflow language.

Write model-facing contracts as operational instructions. State the objective,
the meaning of each input, the evidence needed for a decision, the exact output
form and the next step when evidence is missing or an operation fails. For a
classifier, describe positive signals and the boundary with neighboring choices;
do not rely on short labels to convey completion or failure semantics. Separate
missing observations, observed defects, stale revisions and unavailable resources.

Use headings or short field lists when they make several responsibilities easier
to follow. Bind supported env.* placeholders to facts supplied by the receiving
machine; never invent environment keys or hard-code another host's paths and
model limits. Code-generated feedback can interpolate facts it actually holds:
the operation, phase, exact identity, expected constraint, observed status, limit
and continuation cursor. Keep structured evidence beside that explanation.
Do not print credentials or entire unrelated payloads into diagnostic prose.

Use runtime JSONPath templates when a child needs exact shared caller data that
must not be rewritten into generated arguments. Select only the needed fields,
label them as task data and separate each block from surrounding instructions
with blank lines. For example, surround `$.parent.input.goal` with double braces
in the child body. New data can travel through next.input or existing versioned
instance State. A reader dependency still requires a grant. This does not compress data,
make absent fields optional or allow skipping complete acceptance evidence.

Describe whether a call was refused before dispatch, accepted and pending,
completed, or left with an uncertain effect. A failed observer cannot undo an
earlier action. Give the smallest useful repair while preserving original input,
candidate bytes and completed work. Additional words should resolve ambiguity;
avoid repeating whole catalogs or evidence already present in the request.
Evaluate contrasting cases and recovery behavior on the selected model; more
detailed wording alone is not proof of more reliable decisions.

Keep successive decisions distinct. Deciding what an object is does not decide
whether it is complete or valid. When the goal sends incomplete members of a
category to review, an upstream classifier must still admit those members to
that validation path. Do not make a downstream required field a prerequisite
for recognizing the category: that makes its missing-field review unreachable.
State this distinction in both branch descriptions and instructions. Exercise
the complete public path with one otherwise valid input missing each required
field, as well as a true non-member; do not test the validator only in isolation.

Use the selected model's declared settings defaults unless the task needs a
measured override. A short final JSON value does not imply a small generation
allowance: reasoning and visible output can share `max_output_tokens`, and
omitting `effort` retains the catalog's effort. Test the pair on representative
inputs before reducing that allowance. Reaching the output limit is an
incomplete response, never a successful partial extraction; keep its evidence
and repair the routine's settings in a new preparation. Do not drop fields,
accept partial JSON or replay earlier effects to make a capped response pass.

Avoid the mistakes that most often fail a first build:

- Frontmatter is YAML. The null type is the quoted string: write
  `type: 'null'`. An unquoted null is the null value and is refused.
- A plain value that contains a colon followed by a space is read as a mapping.
  Quote the whole value or write it as a block scalar after `|` or `>`.
- Model settings such as max_output_tokens and effort belong inside `model`,
  beside `select`, never at the top level of the frontmatter. Schema keywords
  such as `additionalProperties`, `required` and `properties` belong inside
  `input` or `output`; at the top level they are unknown fields and fail the
  build.
- A source without `model` and without `language` is non-callable instructions
  and accepts no input, output or next.
- A runtime template path inside double-brace tags, such as $.input.correction,
  must resolve on every invocation; a missing value fails the position before
  inference. Make such a field required, or have the calling code always pass
  it.
- A classification output holds judgments only: each property is an enum, a
  const, a oneOf of constants, a boolean or a described probability from 0 to
  1, inside a closed required object. A free string such as a title belongs to
  a generation routine; preparation refuses a classifier that declares one.

In a code routine a failed Tool call rejects and is recorded as a failed call
that the user sees in Activity. Do not probe with a call you expect to fail.
To learn whether a file exists, list its directory. Read a file only when the
listing shows it, and replace it with the version that read returned.

[[native_examples]]

[[model_composition]]

For independent declared calls, this checked join retains both results in their
original positions. A failed branch does not cancel accepted siblings; they are
observed before the caller finishes. Serialize conflicting writes instead.

```javascript
export default async function(input, tools) {
  const [impact, action] = await Promise.all([
    tools.impact(input),
    tools.action(input),
  ]);
  return {impact, action};
}
```
