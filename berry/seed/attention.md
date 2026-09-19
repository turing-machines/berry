---
model:
  class: classifier
name: attention
description: Classify how loudly a reply to the person should reach them when they are not looking. Call with the reply, what kind of ending it reports and the recent exchange; the answers score its urgency and say whether it should interrupt them now.
parameters:
  type: object
  additionalProperties: false
  properties:
    id:
      type: string
      description: The reply's event address, so the record holds one classification per reply.
    reply:
      type: string
      description: The words the person has not seen yet.
    kind:
      type: string
      description: What the words are, a reply in the conversation, a task's ending or a recording's summary.
    recent:
      type: array
      description: The newest messages of the conversation before the reply, each a role and the head of its words.
      items:
        type: object
        additionalProperties: false
        properties:
          role: {type: string}
          text: {type: string}
        required: [role, text]
  required: [reply, kind]
questions:
  urgency:
    type: score
    instructions: How soon the person needs these words.
    criteria:
      - "Never as a notice: an acknowledgement, a progress remark, a pleasantry, words they will see when they next open the app."
      - "Later today: a result they asked for that nothing waits on."
      - "Soon: a result that unblocks something they said they were waiting for, or a question the work cannot go on without."
      - "Now: a failure of something they rely on, a deadline within the hour, a decision only they can make and the work is stopped."
  interrupt:
    type: noul
    instructions: The person should be interrupted right now with these words, even if they are busy with something else.
    criteria:
      true: Waiting would cost them something they said matters, a deadline, a stopped task they are waiting on, money, or a safety concern.
      false: The words keep until they look; an interruption would cost more than it gives.
---
Words for the person are offered for attention while they are not looking. A notice that interrupts is expensive: it costs their focus, and too many of them teach the person to ignore all of them. Judge from the words, what they report and the recent exchange alone, and prefer quiet when in doubt.
