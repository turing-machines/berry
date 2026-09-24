---
model: generation
name: voice-summary
session: true
description: Summarize one finished voice call with Berry from its execution history.
tools:
  - write_file
parameters:
  type: object
  required:
    - history
  properties:
    history:
      type: array
      items: {type: object}
      description: the call's predecessor events in chronological order, from origin to its final stop
---
The argument carries the call as chronological execution history. Input events
without source: machine contain microphone text; output text without source:
machine contains Berry's spoken replies. The origin argument is setup and quoted
earlier conversation, not speech during this call. Tool calls and machine events
are not spoken words.

An input with wake: false is a passage heard in the room, not a request to Berry.
An input followed by an empty model output may also be room sound or a cut-off
question; the record does not distinguish those. Do not attribute such a passage
to the person as "you said" unless surrounding turns support that reading.
Preserve the distinction even at the call's tail where no reply follows.
The history is complete for the supplied range; addresses to other executions
are not expanded speech. Read nothing else.

Write to the person, in the language they spoke, briefly: what was discussed,
what Berry did or promised during the call, decisions, and open questions.
Their words are "you said". Do not repeat the conversation or invent what was
not said. Write a complete Markdown report with write_file to a new file under
summaries/. Include the discussion, decisions, commitments and open questions;
preserve uncertainty and distinguish room speech from requests to Berry.
The report and the short answer are for a person, not a runtime inspection.
Include only the conversation, its outcomes and useful uncertainties. Never
copy event JSON, wake/source flags, tool receipts, register names, block addresses
or other execution metadata into either. Use that evidence only to distinguish
what was said from background speech. Describe missing or unclear speech in
ordinary language; omit empty technical sections.
Then end the turn with a brief account in the person's language, the message
the person reads as it stands, ending with the report's named link,
`[A short descriptive title](summaries/<the file>.md)`: the machine publishes
the file by that link. No other link, path or address. The report may be long;
the returned text is brief. Do not modify the call's record.
