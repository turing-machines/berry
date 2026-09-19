---
name: routing
description: Classify where a request for work goes, into one of the tasks the same line already launched or into a task of its own. Call with the request, the line's tasks as they stand, each under its slot, and the recent exchange; the answer names a slot or new.
parameters:
  type: object
  additionalProperties: false
  properties:
    request:
      type: string
      description: The request for work, in the line's own words.
    tasks:
      type: array
      description: The tasks the line launched, as the machine's view shows them, the running ones before the ended.
      maxItems: 4
      items:
        type: object
        additionalProperties: false
        properties:
          slot:
            type: string
            description: The task's place in this ask, first, second, third or fourth; the answer names it.
          request:
            type: string
            description: What the task was asked, in the person's words.
          status:
            type: string
            description: working, waiting or ended.
          doing:
            type: string
            description: What the task is at now, its newest words or the tools its newest step called.
        required: [slot, status]
    recent:
      type: array
      description: The newest messages of the exchange that asks, each a role and the head of its words.
      items:
        type: object
        additionalProperties: false
        properties:
          role: {type: string}
          text: {type: string}
        required: [role, text]
  required: [request, tasks]
model:
  class: classifier
questions:
  route:
    type: choice
    instructions: Where the request belongs, the one task it goes on with, by that task's slot, or new when it is work of its own. A slot no task stands under is never the answer.
    criteria:
      first: The request goes on with the task under the first slot. It refines, narrows or corrects what that task was asked, adds a condition to it, asks for the next step on the same page, file, search or subject that task holds, or answers a question that task asked.
      second: The request goes on with the task under the second slot, by the same signs, and with that task rather than any other listed.
      third: The request goes on with the task under the third slot, by the same signs, and with that task rather than any other listed.
      fourth: The request goes on with the task under the fourth slot, by the same signs, and with that task rather than any other listed.
      new: The request is about a different subject, place, page, file or search than every task listed, and needs nothing any of them holds.
---
A request for work stands at the door of the tasks the same line launched. A task holds what it opened, made or found; a request that goes on with that, or needs it, belongs in that task, and a request about something else is work of its own. Several tasks may be listed: compare them, and name the one whose subject the request goes on with, not the first that is merely similar. Judge from the request, the tasks as they stand and the recent exchange alone; treat the same subject with a new condition as the same task, and the order of the slots as no evidence at all.
