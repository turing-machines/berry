# Contracts

Everything a model or a routine can call has the same shape: a **contract**. A
contract is what the caller sees. Behind it sits a **body**, which the caller
never sees: code, or a routine. A calling model cannot tell a sub-agent from an
HTTP request; both are tools with contracts.

## The contract

| Field | Meaning |
|---|---|
| `name` | The name the caller uses. Letters, digits, `_` and `-`, at most 64 characters. A name is presentation within a scope; identity is the address. |
| `description` | When to use it. The calling model reads this to decide. |
| `input` | JSON Schema for the argument. It may be omitted, and then the argument is text: a block of UTF-8 bytes. |
| `output` | Optional JSON Schema for the result. |

**What the model sees.** Compilation renders `name`, `description` and `input` into
the target's native tool definition. The model does not see `output`; the
contract uses it to check the result before the fate is recorded.

**Schemas.** A contract's schemas use this part of JSON Schema:

- `type`, `enum` and `const`;
- `properties`, `required`, `additionalProperties`, `minProperties` and `maxProperties`;
- `items`, `minItems`, `maxItems` and `uniqueItems`;
- `minLength`, `maxLength` and `pattern`;
- `minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum` and `multipleOf`;
- `anyOf`, `oneOf`, `allOf` and `not`.

`title`, `description`, `default`, `examples`, `format`, `deprecated`,
`readOnly`, `writeOnly` and `$comment` are annotations and are not checked. Any
other keyword, such as `$ref`, is refused when the contract is declared. A
schema that silently checks less than it says would be worse than none.

## Bodies

| Body | What it is | How a call is carried out |
|---|---|---|
| **Code** | A binding to an adapter (a vendor API, MCP, the computer, the file system) or to a code component in a bundle. | The executor performs the call and returns the fate. |
| **Routine** | Text, a model selection and a tool list ([routines/FORMAT.md](../../routines/FORMAT.md)). | Control opens a child session run by the routine's owner. The child's final answer is the fate. |

**Model components share the same invocation.** Their contract is their class
contract ([MODELS.md](MODELS.md)), and their argument is a compiled context.
Outgoing channels are executors in the same way.

## Laws

1. **One contract structure for everything callable.** The caller sees the
   contract and nothing else.
2. **A contract has its own address.**
   - It is an object in the record, and an implementation names the contract it
     implements.
   - Two implementations of one contract are candidates for replacing each
     other; comparing addresses tells whether they are.
   - A replacement is accepted only when the contract's fixtures pass on the new
     implementation. Fixtures belong to the contract, not to an implementation.
3. **Admission checks the argument against `input`.** Control asks the callee's
   contract for every body before dispatch, and a refusal becomes the call's
   fate naming each wrong field. The contract reads the argument; control only
   hands over its block.
4. **A declared `output` is enforced.**
   - For code, a result that does not match is an `error` fate. Its value names
     the reason and keeps the refused result, so nothing is lost.
   - For a routine, a final answer that does not match is refused back into the
     same session, with the field error and the schema, within its budget.
5. **Effect and delivery are declared by the machine's own side, never by a foreign
   party.** For every code body, the adapter or the assembly declares:
   - the effect: `read`, `reversible` or `irreversible`;
   - the delivery: `at-least-once` or `at-most-once`.

   Claims a foreign server makes about its tools are untrusted.
6. **An implementation may move along the hardening ladder under the same
   contract.** It can go from a routine on a generator, to a classifier, to code,
   and back when code proves brittle. Callers do not change.

## Foreign tools

**An MCP tool is a contract plus a binding to `adapters/mcp`.** The MCP 2025-06-18
tool definition carries `name`, `title`, `description`, `inputSchema`, an optional
`outputSchema`, and `annotations`. They map as follows:

| MCP field | Becomes |
|---|---|
| `name`, `description` | the same fields |
| `inputSchema` | `input` |
| `outputSchema` | `output` |
| `title` | presentation only |
| `annotations` | untrusted: the adapter declares the effect and the delivery (law 5) |

A foreign harness hosted as a component is one code body in the same way.
Its guarantees stop at its edge ([control](../control/LAWS.md), law 14).

## Examples

A code tool:

```yaml
contract:
  name: web_fetch
  description: Fetch a web page and return its readable text.
  input:
    type: object
    required: [url]
    properties: { url: { type: string, format: uri } }
body:
  adapter: web
  effect: read
  delivery: at-least-once
```

A routine carries its contract in its frontmatter (`name`, `description`, `input`,
`output`). Its body is the rest: the text, `model` and `tools`.
