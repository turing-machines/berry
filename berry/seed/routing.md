---
model:
  class: classifier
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
            description: working, waiting, ended or failed; a failed task was closed by a fault before its result, and a request to run it again or to go on with what it made goes on with it as with an ended one.
          doing:
            type: string
            description: What the task is at now, its newest words or the tools its newest step called; for an ended task, how it ended.
          holds:
            type: array
            description: What the task's calls were about, newest first, each as tool and subject, the searches it ran, the pages it opened, the files it touched, the asks it gave its skills. This is what the task holds.
            items: {type: string}
          made:
            type: array
            description: What the task made, newest first, the files it wrote, each by its path, and the screens it stored, each as screen and title. These stand however many calls came after them.
            items: {type: string}
          heard:
            type: array
            description: The words the task heard after it was launched, newest first, refinements already routed into it and answers to its questions. The task's subject is its request as these changed it.
            items: {type: string}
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
questions:
  route:
    type: choice
    instructions: Where the request belongs, the one task it goes on with, by that task's slot, or new when it is work of its own. A slot no task stands under is never the answer.
    criteria:
      first: The request goes on with the task under the first slot. It refines, narrows or corrects what that task was asked, adds a condition to it, asks for the next step or another thing on the same site, page, file, search or subject that task holds, points at what that task holds without naming it, or answers a question that task asked.
      second: The request goes on with the task under the second slot, by the same signs, and with that task rather than any other listed.
      third: The request goes on with the task under the third slot, by the same signs, and with that task rather than any other listed.
      fourth: The request goes on with the task under the fourth slot, by the same signs, and with that task rather than any other listed.
      new: The request names a subject of its own, a different subject, place, page, file or search than every task listed, and needs nothing any of them holds. A request that only points (it, them, there, their, that one, the same, this) names no subject of its own and is never new while a task holds what it points at.
---
A request for work stands at the door of the tasks the same line launched. A task holds what it opened, made or found; a request that goes on with that, or needs it, belongs in that task, and a request about something else is work of its own. A task's subject is more than its first request: `heard` holds the refinements it already took, `holds` the searches, pages and files its calls were about, `made` the files it wrote and the screens it stored, `doing` what it is at or how it ended. A request that names no subject of its own ("only morning ones", "scroll to the prices", "which of them are wider", "find their returns policy", "add a column", "make it shorter") points at something a task holds, and goes on with the task whose `holds`, `made`, `heard` or `doing` it fits, with full confidence when only one task fits: the page that has prices, the search that has departures, the file that has columns. A request that answers a question a waiting task asked in `doing` belongs to that task. Several tasks may be listed: compare them, and name the one whose subject the request goes on with, not the first that is merely similar. Judge from the request, the tasks as they stand and the recent exchange alone; treat the same subject with a new condition as the same task, and the order of the slots as no evidence at all.
