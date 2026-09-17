---
name: call-summary
description: Summarize one finished voice call with Berry from its transcript.
parameters:
  type: object
  additionalProperties: false
  required:
    - source
  properties:
    source:
      type: string
      description: the call session's execution head
    session:
      type: string
      description: the call session's reference, what a link to the call names
    transcript:
      type: array
      items:
        type: string
      description: the call as lines in order, `you` for the person and `Berry` for its own spoken replies
    unread:
      type: string
      description: where the transcript was cut when it did not fit; absent when it is whole
    link:
      type: string
      description: the link target the summary opens with, to copy exactly
effects: memory
---
The argument carries the call as `transcript` lines in the order they were
spoken: `you` is the person, `Berry` its own spoken replies. When `unread` is
present the transcript was cut there: summarize the lines given and say where
the unread part begins.

When the argument has no `transcript`, read `source` instead: it is the
execution head of a finished voice call; read its line with history, loading
linked message content and earlier pages as needed. The person's spoken words
are its inputs, Berry's spoken replies its outputs; the setup argument at its
origin is quoted earlier conversation, not part of the call. Use this exact
head, never a later one.

Write to the person, in the language they spoke, briefly: what was discussed,
what Berry did or promised during the call, decisions, and open questions.
Their words are "you said". Do not repeat the conversation or invent what was
not said. Open with one Markdown link whose words are your own short title of
what the call was about, a few words in the person's language, and whose
target is the argument's `link`, copied exactly, as in
`[Flight options for the Lisbon trip](session:sha256:...)`; without `link`,
the target is `session:` followed by `session` when given. Never another
address: your own argument's is not the call's. No bare address and no time
stamp in the words, the feed shows when it was. Return the summary
as ordinary final text: it is delivered to the person as it stands. The call's
record is not changed.
