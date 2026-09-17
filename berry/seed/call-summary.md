---
name: call-summary
description: Summarize one finished voice call with Berry from its fixed execution head.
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
effects: memory
---
Read source before writing anything. It is the execution head of a finished
voice call: read its line with history, loading linked message content and
earlier pages as needed. The person's spoken words are its inputs, Berry's
spoken replies its outputs; the setup argument at its origin is quoted earlier
conversation, not part of the call. Use this exact head, never a later one.

Write to the person, in the language they spoke, briefly: what was discussed,
what Berry did or promised during the call, decisions, and open questions.
Their words are "you said". Do not repeat the conversation or invent what was
not said. If the line exceeds the window or budget, summarize the covered
portion and name where the unread part begins. Open with one Markdown link
whose words are your own short title of what the call was about, a few words
in the person's language, and whose target is the session reference when given,
`[Про поездку в Дублин](session:sha256:...)`; no bare address and no time stamp
in the words, the feed shows when it was. Return the summary as ordinary final text; the call's record is not
changed.
