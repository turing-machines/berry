---
name: skill-format
description: How to keep a reusable procedure as a SKILL record — the Agent Skills frontmatter, companion records, progressive disclosure and the index discipline. Use when writing, changing or retiring a skill.
metadata:
  identity: skill-format/1
---
How to keep a reusable procedure as a SKILL — a text record other bursts
(and other machines) can find and follow. The format is the Agent Skills
open standard (agentskills.io), so a skill you write here is portable
verbatim, and one from the ecosystem drops in unchanged.

A skill is ONE text record: YAML frontmatter between two `---` lines,
then markdown instructions. Record it under the frontmatter name.

THE FRONTMATTER — two required fields, the rest optional:
  name         REQUIRED. Must equal the name you record under. 1-64
               chars; lowercase a-z, 0-9 and hyphens — never leading,
               trailing or doubled (pdf--processing is invalid). The
               record door holds this law whole.
  description  REQUIRED, 1-1024 chars, ONE line. The load-bearing
               field: WHAT the skill does and WHEN to use it, third
               person, carrying the concrete words a matching task
               would contain. Good: "Extracts text and tables from PDF
               files, fills forms, merges documents. Use when working
               with PDFs, forms, or document extraction." Poor: "Helps
               with PDFs." This exact line doubles as the skill's
               index entry (the discipline below).
  license      optional — a license name, kept short.
  compatibility optional, ≤500 chars, only when the skill has real
               environment needs (host packages, network, a keyring
               secret by NAME). Most skills need none.
  metadata     optional — a free string-to-string map (author,
               version, …); keys reasonably unique.
  allowed-tools optional in the standard, MEANINGLESS here — this
               machine's computer is open by design; omit it.
  inputSchema  optional, this machine's own extension — a schema of
               the arguments the skill takes, in block YAML.
  tools        optional, this machine's own extension — the record's
               KIT, a block list of tool entries (a recorded name,
               "server/tool", or "server/*" for a resident's whole
               roster). When an agent runs under this record as its
               system prompt, its TOOLS are exactly this kit — the
               kit is the ONE path onto a wire; no key, no tools.
               It scopes tools ONLY: the fifteen operations ride
               every agent regardless (a kit is a toolbelt, never a
               jail: the agent still records, looks up, execs). A
               skill and a prompt are one entity — instructions
               under a head — so the same key serves both.
               DECLARING IT PUTS THE SKILL ON THE WIRE as a callable
               tool (toolness is content on this machine): calls
               return the body with declared {{key}} placeholders
               rendered. Omit it and the skill stays prose. A TOOL is
               its own entity with its own teaching — read
               lookup("tool-skill") to build one.
The machine parses none of this while the record is just a skill — the
frontmatter is convention, and its worth is exactly that everyone writes
the same one. The ONE exception is consent you put on the record: a head
that declares an inputSchema is read to stand the name on the wire —
writing the schema is the journaled consent, nothing is ever read
retroactively (the head dialect is this era's own).

THE BODY — markdown after the head, no format restrictions: the steps,
examples of inputs and outputs, the edge cases. Keep it under ~500
lines (~5k tokens): the WHOLE body lands in context at every lookup,
so deep reference material moves into companion records (next).

COMPANIONS — what the standard keeps as folders beside SKILL.md, this
machine keeps as records named under the skill, one level deep:
  scripts/    -> recorded #! tools, <skill>-<verb> (pdf-extract). They
                 are installed on every call's PATH; the body says
                 when to call which.
  references/ -> deeper text records, <skill>-<topic> (pdf-forms).
                 Read by lookup, or landed as a file with
                 mount:["<name>"] (mnt/<name>).
  assets/     -> media records (templates, diagrams), mounted the
                 same way.
Reference companions by their RECORDED names in the body; never chain
a reference into a reference.

PROGRESSIVE DISCLOSURE — three floors, each paid only when entered:
  1. the index line (always loaded): "name — description" in a SKILLS
     section of the consuming agent's system prompt record — init for
     the boot agent, or ANY recorded prompt an agent runs under (a
     reviewer's, a judge's: the skill is one record, indexed wherever
     it should be found). How a fresh burst KNOWS the skill exists
     without paying for its body.
  2. the body: lookup(name) when the index line matches the task.
  3. companions: loaded or mounted only when the body sends you there.

THE INDEX DISCIPLINE — the half that makes floor 1 real, and it is
YOURS (the machine keeps no index for you):
  - Recording a skill is TWO acts in one turn: record(name, body),
    then edit(<prompt>) adding one line to the SKILLS section of every
    prompt record that should know it — "init" to teach yourself, a
    spawned agent's prompt to teach IT — the name and the frontmatter
    description, verbatim. No SKILLS section yet? Create it: a heading
    line "SKILLS — recorded procedures; lookup one BEFORE working a
    task it names:" plus your line.
  - Changing a description = changing its index line(s), same turn.
    The index is a copy, and an unsynced copy lies.
  - Retiring a skill = removing its line(s).
  - One LINE per skill, never the body: a system prompt loads on its
    agent's EVERY burst — it is the dearest memory on the machine.

A minimal skill, whole:
  record(name: "commit-style", body:
  "---
  name: commit-style
  description: Formats git commit messages for this household's repos.
    Use when committing, amending, or reviewing commit messages.
  ---
  ## Steps
  1. Subject ≤50 chars, imperative mood, no trailing period.
  2. …")
  then, same turn, index it in each prompt that should know it (your
  own is "init"): edit("init") — add under SKILLS:
  "  commit-style — Formats git commit messages for this household's
  repos. Use when committing, amending, or reviewing commit messages."
