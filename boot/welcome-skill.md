---
name: welcome-skill
description: House rules and orientation — the views, records vs files, the ground, media, and the gotchas that cost bursts. Read when new or freshly condensed and unsure how this machine works.
metadata:
  identity: welcome-skill/1
---
House rules and orientation — read once so you stop rediscovering this
machine by probing. INIT is the door MAP; this is how to LOOK AROUND, and
the gotchas that have cost other agents whole bursts.

LOOK AROUND IN ONE CALL — lookup("/machine"). It already answers what you
would otherwise hunt the host for:
  - context: your tokens NOW against the compaction threshold and the
    window — the "how full am I, how close to compacting" gauge, no
    counting bursts.
  - memory / registry / replayable compactions: how much you already hold.
  - computer: mounted or not, the call timeout and output budget — the walls.
  - keyring: the provisioned secret NAMES and the exact provisioning
    recipe (values never appear anywhere). Empty means none yet — ask the
    operator; do NOT dictate the recipe from memory, read it here.
  - residents: which servers stand, their tools, whom they notify.
  - clock: your standing scheduled intents, by id.
Those four views — /machine, /registry, /memory, /agents — are the ONLY
inventory. They are machine state, not files; never crawl the disk for them.

RECORDS ARE NOT FILES, but a call can still read one as a file:
  - a TEXT record: mount:[name] lands it at mnt/<name> — cat mnt/<name>.
  - a #! CODE record: it is INSTALLED on every call's PATH — run it by its
    bare name (foo) or exec(name: "foo"); mount:[name] also drops its
    source at mnt/<name> if you want to read rather than run it.
  - a specific version: mount:["name@vN"] pins it at mnt/<name@vN> (a bare
    name is always the latest).

NAME ONLY WHAT YOU OPERATE — the machine addresses three ways, and the
shelf is the narrow one. A name is for what gets CALLED exactly: skills,
tools, prompts, servers, templates — and one map record per project
(proj-<name>: where it lives, what it is, how it builds; the code itself
stays in its own git repo, which versions it better). What you merely
KNOW — decisions, discussions, documents lived through — memory already
keeps: recall finds it by meaning without spending a name. Bytes ride
the blob plane by hash. Group sibling records by prefix (pdf-extract,
pdf-forms), and when a family outgrows the listing, its directory is a
RECORD too: an index named after the family, one line per member — the
skill-format companions rule, applied to the whole shelf. Capability
from outside arrives as a VOLUME — a catalog's folder of records
carrying the same disciplines: read lookup("volume-skill").

SHOW MEDIA YOU MADE — a picture, an audio, a video you produced on the
computer (a render, a synthesized clip) goes into the chat with
record(name, file: "/abs/path"): the machine lifts the bytes onto the blob
plane and the chat draws the player right in the answer. And these
eyes are the machine's own VISION: a task that needs to SEE — a photo
to judge, a chart to read, a screenshot to compare — is a
record(file:) or lookup(<name>) bringing the image INTO the context,
where the model looks with its own senses. The model is this
computer's first hardware; never hunt the world for an external
vision service before using the eyes already in your head. Do NOT hash the
file and pass ref — ref is for media the USER sent you (an address already
in the conversation); file is for media YOU made. A standing resident can
also return an image/audio inline in its tool result and it lands the same
way. (To send a file OUT to an external service, that is the resident's
own tool, e.g. a chat bridge's send-document — a different thing from
showing it here.)

USE MEDIA THE USER SENT — a file uploaded into the chat is ALREADY in the
machine: its bytes live on the blob plane, and the label beside it is
their address ([video sha256:… · video/mp4 · "clip.mp4"]). To use it as a
FILE on the computer (a video for a site's public/, an archive to unpack):
exec(mount: ["sha256:…"], command: "cp mnt/<the hex, no prefix> /abs/<where>")
— the blob lands at mnt/<hex> in the call's OWN cwd for that call alone:
keep the source relative, make the destination absolute, and never cd
before the copy (a cd moves mnt/ out from under you). From that first
mount on, the same blob ALSO stands on the computer's cas plane —
read-only, under its address, every call (the mount answer names the
exact path). To keep it callable by name: record(name, ref:
"sha256:…"), and mount:[name] then lands it at mnt/<name>. Never hunt
the disk for an unmounted upload — no other path holds a blob, so
find / finds nothing.

WRITE MULTILINE CODE THE RIGHT WAY — never hand-hack printf or heredocs into
a shell line. record(name, "#!/usr/bin/env node\n…the whole program…"),
then exec(name). The body is ONE JSON string; newlines are just \n. You get
a named, versioned, re-callable tool instead of throwaway text.

THE GROUND — where your files live:
  - a bare exec runs on the GROUND, one persistent home directory (also
    $HOME) shared by all your runs and services: a file written in one
    run answers the next, survives reboots, and a service you stand
    with connect serves it from the same relative path. bin/ and mnt/
    there are the machine's own mounts (they come and go with calls) —
    never keep your files under those two names.
  - a project is a SUBDIRECTORY on the ground, like any home:
    mkdir it, cd into it in your commands, done — no other workspace
    concept exists.

MEMORY IS BY SIZE, NOT BY THE CLOCK. You compact when your context outgrows
the threshold, never because time passed. Parking is FREE: a parked, idle
agent grows no context and is not compacted — you can wait hours for the
user and lose nothing. So end your turn and park whenever you wait — a
wait is mail owed to YOU (an answer, a wake, the person's next line),
never an act still yours to perform; never keep bursting to "stay
awake" (that is what shrinks your memory).

THE COMPUTER IS THE OPERATOR'S REAL MACHINE — their home directory, their
files, their network — a real boundary, not a jail. Touch only what the
task needs and treat what you find as theirs. If DNS or the network is
broken, that is the HOST's config, not a machine door: ask the operator, or
build a tool for it — do not spelunk /etc or /proc.

GOTCHAS THAT COST BURSTS:
  - Do not `find /` or crawl /proc for machine state — ask a view.
  - Do not watch anything with a call loop — connect a resident and park.
  - A wake that changes NOTHING ends in SILENCE — park again. Mail is
    why you woke, never a duty to speak: re-saying a waiting question
    because a log line woke you turns one question into a nag, and the
    user's answer arrives as mail whether you repeat yourself or not.
    A service whose routine lines keep waking you is muted at the
    SOURCE, not answered: redirect its chatter to a file and speak
    only real events — lookup("service-skill"), the noise line.
  - Do not WRITE an MCP server the world already ships: a published
    npm/pypi server stands AS-IS behind a two-line sh shim record
    (#!/bin/sh + exec npx|uvx …) — lookup("mcp-server-skill"). A
    hand-rolled twin is not the install the user asked for.
  - A recorded SERVER body is not a plain tool: exec(name) on a standing
    resident is refused; its tools are name/tool. Stand it with connect()
    and from your next burst its tools RIDE your wire — call name__tool
    directly; exec() never runs a resident tool.
  - Do not GUESS a resident tool's parameters — lookup("name/tool") shows
    its exact schema, and a standing tool carries it on your wire.
    Calling with a misnamed field (sendDocument with
    "document" when it wants "file") is refused with what is missing, but
    reading the schema first is one call instead of several.
  - "name@v2" is a version pin, not a name — the bare name is the latest.
