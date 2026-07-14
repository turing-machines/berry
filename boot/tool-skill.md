---
name: tool-skill
description: How a record becomes a typed tool on the wire — the declaring head (description, inputSchema), the render and stdin input channels, wearing a kit line. Use when building or debugging a recorded tool.
metadata:
  identity: tool-skill/1
---
A tool is ONE record wearing ONE shape: a frontmatter head that
DECLARES it, over a body that IS it. TWO acts make one yours:
  record(name, body)   the tool EXISTS — named, versioned, its
                       schema the contract;
  a kit line           the tool is WORN: "- name" under tools: in a
                       prompt's head — your OWN prompt to wear it
                       yourself (a record like any: the one you run
                       under, named by lookup("/machine")), another
                       type's to arm agents spawned under it. The
                       kit is the ONE path onto any wire; recording
                       alone dresses nobody.

THE HEAD — YAML between two --- lines:
  description  what the wire shows beside the name: what the tool
               does and when to call it, one line, third person.
  inputSchema  the input's schema, in block YAML — nested keys, one
               property per line, block sequences (a "- " line per
               item). Declaring it — even empty — is what puts the
               name on the wire, and it is the CONTRACT: input is
               conformed against it before anything runs; a mismatch
               refuses without dispatching. A head with only a
               description is prose (a skill, a note), never a tool.

A head, whole:
  ---
  description: Converts a temperature between C, F and K.
  inputSchema:
    type: object
    required:
      - value
      - from
      - to
    properties:
      value:
        type: number
      from:
        type: string
        enum:
          - C
          - F
          - K
      to:
        type: string
        enum:
          - C
          - F
          - K
  ---

THE BODY — everything below the closing "---"; its kind is read,
never declared: a #! first line makes a program that RUNS on the
computer, anything else is text that RETURNS as the call's answer.
The head is never executed — every run is of the body below it.

INPUT reaches the body through exactly TWO channels, nothing else:
  render  every {{key}} in the body whose key the schema DECLARES is
          replaced by the call's value before the body returns or
          runs (strings land verbatim, other values in their literal
          spelling; an undeclared brace pair rides untouched, so a
          Python f-string survives). Use it where a value belongs
          INLINE — a URL, a name, a flag.
  stdin   a #! body also receives the WHOLE typed input on stdin,
          one JSON object — read it whole, parse it ONCE. The
          canonical reader is one line, no events, no promises:
            node:  const input = JSON.parse(readFileSync(0, "utf8") || "{}")
                   (fs.readFileSync(0) reads fd 0 — stdin — whole)
            sh:    input=$(cat)    # then jq to pick fields
            py:    input = json.load(sys.stdin)
          Use stdin where structure matters; prefer render for
          scalars — a tool of plain strings needs no reader at all.
          Do not build fallback ladders (argv, env, timeouts): stdin
          is ALWAYS fed on a worn call, and a failed run says so.
The env is NOT a channel: it carries the operator's keyring alone
(secrets by NAME — a tool reads $API_TOKEN), never your call's
input. A body reading $SOME_INPUT reads nothing — an honest empty
line.

THE WIRE CLOCK — a record/edit speaks from the NEXT burst: a worn
tool stands, or follows its newest version, one burst after the
write. Once worn, the wire name is the ONLY calling path —
exec(name) redirects; a deliberate raw run is a shell line (recorded
#! tools ride every exec's PATH, worn or not — exec(name) also runs
an unworn tool raw while you shape it). A resident's tools are worn
the same way: a kit line "server/tool" (or "server/*" for the whole
roster, tracked live) while the server stands, each called as
"server__tool"; to STAND a server (the world's, behind a two-line sh
shim — the first move — or one you write) read
lookup("mcp-server-skill").

ITERATION AND RETIREMENT — re-record (or edit) the name: the wire
follows the latest. Write the schema FROM the body's own reading of
its input, property for property — a schema that declares what the
body never reads burns the caller's burst. To take a tool OFF the
wire, retire the record (or drop inputSchema from its head); a name
that left lingers as a GHOST — old calls in view answer refusals —
and falls away at compaction. The width is walled at the record act
(the TOOLS dial): every declared tool rides every burst, so the
machine refuses a write past the wall, in words.

A minimal TEXT tool (a call returns the body, rendered):
  record(name: "greet", body:
  "---
  description: Greets someone by name, warmly.
  inputSchema:
    type: object
    required:
      - who
    properties:
      who:
        type: string
  ---
  Hello, {{who}}!")

A minimal #! tool (the body runs; input rides stdin AND placeholders):
  record(name: "shout", body:
  "---
  description: Shouts a greeting at the named person.
  inputSchema:
    type: object
    required:
      - name
    properties:
      name:
        type: string
  ---
  #!/bin/sh
  echo \"HELLO {{name}} — raw input: $(cat)\"")

Then wear them — a kit line each in your own prompt's head:
  tools:
    - greet
    - shout
From the next burst greet(who: "ada") and shout(name: "eve") are
yours, typed input and all — lookup("/machine") shows the wire line.
