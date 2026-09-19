---
name: continuation
description: Decide whether a request for work goes on with a task the same line already launched, or is work of its own. Call with the request, one candidate task as it stands and the recent exchange; the answer says whether the request continues that task.
parameters:
  type: object
  additionalProperties: false
  properties:
    request:
      type: string
      description: The request for work, in the line's own words.
    task:
      type: object
      description: One task the line launched, as the machine's view shows it.
      additionalProperties: false
      properties:
        request:
          type: string
          description: What the task was asked, in the person's words.
        status:
          type: string
          description: working, waiting or ended.
        doing:
          type: string
          description: What the task is at now, its newest words or the tools its newest step called.
      required: [status]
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
  required: [request, task]
model:
  class: classifier
questions:
  continues:
    type: noul
    instructions: The request goes on with this task, rather than being work of its own.
    criteria:
      true: It refines, narrows or corrects what the task was asked, adds a condition to it, asks for the next step on the same page, file, search or subject the task holds, or answers a question the task asked.
      false: It is about a different subject, a different place, page, file or search than the task's, and needs nothing the task holds.
---
A request for work stands at the door of a task the same line launched. A task holds what it opened, made or found; a request that goes on with that, or needs it, belongs in the task, a request about something else is work of its own. Judge from the request, the task as it stands and the recent exchange alone, and treat the same subject with a new condition as the same task.
