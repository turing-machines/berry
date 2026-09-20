---
model:
  class: generation
name: voice-summary
description: Summarize one finished voice call with Berry from its transcript.
parameters:
  type: object
  additionalProperties: false
  required:
    - source
    - link
    - transcript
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
      description: the call as lines in order, `you` for the person, `Berry` for its own spoken replies, `heard` for what the microphone took in that was no turn to Berry
    unread:
      type: string
      description: where the transcript was cut when it did not fit; absent when it is whole
    link:
      type: string
      description: the link target the summary opens with, to copy exactly
---
The argument carries the call as `transcript` lines in the order they were
spoken: `you` is the person, `Berry` its own spoken replies. A `heard` line is
what the microphone took in that was no turn to Berry: sound in the room, other
people's talk, a long stretch written down while it was still going on, or
words whose answer was cut short. It stands as `heard` wherever it is, before
an answer, after one, or at the call's end. It is not what the person asked of
Berry and never "you said": leave it out unless the lines around it show the
person meant it, as when the `you` line right after it carries the same
sentence on. When `unread` is present the transcript was cut there: summarize
the lines given and say where the unread part begins. Read nothing else: the transcript is the call as it
was spoken, and `source` and `session` are only what the link opens.

Write to the person, in the language they spoke, briefly: what was discussed,
what Berry did or promised during the call, decisions, and open questions.
Their words are "you said". Do not repeat the conversation or invent what was
not said. Open with one Markdown link whose words are your own short title of
what the call was about, a few words in the person's language, and whose
target is the argument's `link`, copied exactly, as in
`[Flight options for the Lisbon trip](session:sha256:...)`; never another
address, your own argument's is not the call's. No bare address and no time
stamp in the words, the feed shows when it was. Return the summary
as ordinary final text: it is delivered to the person as it stands. The call's
record is not changed.
