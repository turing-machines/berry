# Tools

Everything a model can call is a **tool**, and what the model sees of it is a
**tool definition**. These are the canon's own names:

- MCP 2025-06-18 names the type `Tool`: "A tool definition includes: name,
  title, description, inputSchema, outputSchema, annotations".
- Anthropic calls it a "tool definition" with `name`, `description` and
  `input_schema`.
- OpenAI calls it a "function definition", and says that "a function is a
  specific kind of tool".

Behind a tool sits a **body**, which the calling model never sees: code, or a
routine. A calling model cannot tell a sub-agent from an HTTP request; both are
tools. The OpenAI Agents SDK names the same idea "agents as tools".

## The tool definition

| Field | Meaning |
|---|---|
| `name` | The name the model calls. Letters, digits, `_` and `-`, at most 64 characters. A name is presentation within a scope; identity is the address. |
| `description` | When to use it. The calling model reads this to decide. |
| `input_schema` | JSON Schema for the argument. It may be omitted, and then the argument is text: a block of UTF-8 bytes. |
| `output_schema` | Optional JSON Schema for the result. |

**What the model sees.** Compilation renders `name`, `description` and
`input_schema` into the target's native tool definition. The model does not see
`output_schema`; the tool definition uses it to check the result before it is
recorded.

**Schemas.** A tool definition's schemas use this part of JSON Schema:

- `type`, `enum` and `const`;
- `properties`, `required`, `additionalProperties`, `minProperties` and `maxProperties`;
- `items`, `minItems`, `maxItems` and `uniqueItems`;
- `minLength`, `maxLength` and `pattern`;
- `minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum` and `multipleOf`;
- `anyOf`, `oneOf`, `allOf` and `not`.

`title`, `description`, `default`, `examples`, `format`, `deprecated`,
`readOnly`, `writeOnly` and `$comment` are annotations and are not checked. Any
other keyword, such as `$ref`, is refused when the tool is declared. A schema
that silently checks less than it says would be worse than none.

## Bodies

| Body | What it is | How a call is carried out |
|---|---|---|
| **Code** | A binding to an adapter (a vendor API, MCP, the computer, the file system) or to code in a bundle. | The handler performs the call and returns the result. |
| **Routine** | Text, a model selection and a tool list ([routines/FORMAT.md](../../routines/FORMAT.md)). | The runner opens a child session run by the routine's policy. The child's final answer is the result. |

**Built-in tools** such as `start` are tools the machine itself provides. A model
sees their definitions like any other.

**A model is not a tool.** No model calls a model by choosing it from a list. A
model is identified by its endpoint ([MODELS.md](MODELS.md)) and is called only
by the routine that runs on it. Its argument is a compiled context.

## Laws

1. **One tool definition for everything a model can call.** The model sees the
   definition and nothing else.
2. **A tool definition has its own address.**
   - It is an object in the history, and a body names the tool it implements.
   - Two bodies behind one address are candidates for replacing each other.
     Comparing addresses tells whether they are.
   - A replacement is accepted only when the tool's evals pass on the new body.
     Evals belong to the tool, not to a body.
3. **Admission checks the argument against `input_schema`.** The runner asks the
   callee's tool definition before dispatch, for every body. A refusal becomes
   the call's result and names each wrong field. The definition reads the
   argument; the runner only hands over its block.
4. **A declared `output_schema` is enforced.**
   - For code, a result that does not match becomes a `failed` one. Its value names
     the reason and keeps the refused result, so nothing is lost.
   - For a routine, a final answer that does not match is refused back into the
     same session, with the field error and the schema, within its budget.
5. **A handler's effects are declared by the machine's own side, never by a
   foreign party.** For every code body, the adapter or the assembly declares
   them under the names MCP gives its tool annotations:
   - `readOnly`: it does not modify its environment;
   - `destructive`: it may perform destructive updates, which need an approval;
   - `idempotent`: calling it again with the same argument has no further
     effect, so it may be performed again after a crash.

   Here they are facts. Claims a foreign server makes about its tools are
   untrusted: MCP itself calls its annotations "hints".
6. **A body may move along the hardening ladder under the same tool.** It can
   go from a routine on a generator, to a classifier, to code, and back when
   code proves brittle. Callers do not change.

## Foreign tools

**An MCP tool is a tool definition plus a binding to `adapters/mcp`.** The MCP
2025-06-18 tool definition maps as follows:

| MCP field | Becomes |
|---|---|
| `name`, `description` | the same fields |
| `inputSchema` | `input_schema` |
| `outputSchema` | `output_schema` |
| `title` | presentation only |
| `annotations` | untrusted: the adapter declares `readOnly`, `destructive` and `idempotent` itself (law 5) |

A foreign harness hosted as a component is one code body in the same way. Its
guarantees stop at its edge ([runner](../runner/LAWS.md), law 14).

## Examples

A code tool:

```yaml
tool:
  name: web_fetch
  description: Fetch a web page and return its readable text.
  input_schema:
    type: object
    required: [url]
    properties: { url: { type: string, format: uri } }
body:
  adapter: web
  readOnly: true
  destructive: false
  idempotent: true
```

A routine carries its tool definition in its frontmatter: `name`,
`description`, `input_schema` and `output_schema`. Its body is the rest: the text, `model` and
`tools`.
