---
name: speaking
description: Classify words the machine holds for a call, whether they should be spoken now or wait for a pause in the people's own talk. Call with the held words, what kind of ending they are, the recent exchange on the call and the silence since the last word; the answers say whether to speak now and how urgent the words are.
parameters:
  type: object
  additionalProperties: false
  properties:
    id:
      type: string
      description: The held words' id, so the record holds one classification per ask.
    words:
      type: string
      description: What the machine has to say, a task's ending or a summary.
    kind:
      type: string
      description: What the words are, a task's ending, a recording's summary or a reminder.
    transcript:
      type: array
      description: The newest lines of the call, each a role and its words, the people as user and Berry as assistant.
      items:
        type: object
        additionalProperties: false
        properties:
          role: {type: string}
          text: {type: string}
        required: [role, text]
    silence_ms:
      type: number
      description: Milliseconds since the last word on the call.
  required: [words, kind, transcript, silence_ms]
model:
  class: classifier
questions:
  now:
    type: noul
    instructions: Berry should speak these words right now, into the call as it stands.
    criteria:
      true: Their last words to Berry asked for this very result, or told Berry to say the moment it is done, so the words are welcome now, even over their talk. Otherwise, nobody has spoken for about three seconds or more, whatever they were talking about before.
      false: Nobody asked to hear it the moment it came, and the people are in the middle of their own exchange, one has just asked the other a question, or somebody is plainly still talking; the words keep.
  urgency:
    type: score
    instructions: How long these words can wait.
    criteria:
      - "Until the call ends: an acknowledgement, a progress remark, a summary nobody asked for."
      - "Until the next pause: a result they asked for that nothing waits on."
      - "Soon, at the first gap in a sentence: a result they said they were waiting on, or a question the work cannot go on without."
      - "Now, whatever the talk: a failure of something they rely on, a deadline within minutes, a safety concern."
---
Berry is on a call where people also talk among themselves. Words the machine holds for the call are spoken at a pause, never over the people, unless they cannot wait. Judge from the transcript, the silence and the words alone: a question one person asks another is theirs to answer; a request to Berry to say when it is done, or a question to Berry that these very words answer, makes them welcome at once, over the talk; three seconds of silence is a pause, and a longer one a plain invitation, whatever they were talking about before. Prefer waiting while somebody is still talking, and never hold what the people asked to hear the moment it came.
