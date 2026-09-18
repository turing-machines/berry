---
name: triage
description: Decide what a message to the conversation asks for before acting on it. Call with the message, the sessions open on this machine and the recent exchange; the answers say whether it asks for work, continues a task, or holds several requests.
parameters:
  type: object
  additionalProperties: false
  properties:
    message:
      type: string
      description: The message as the person wrote it.
    open_tasks:
      type: array
      description: The tasks open or just ended on this machine, from the observation, each with its session and request.
      items:
        type: object
        additionalProperties: false
        properties:
          sessid: {type: string}
          request: {type: string}
          status: {type: string}
        required: [request]
    recent:
      type: array
      description: The newest messages of the conversation before this one, each a role and the head of its words.
      items:
        type: object
        additionalProperties: false
        properties:
          role: {type: string}
          text: {type: string}
        required: [role, text]
  required: [message]
model:
  class: decision
questions:
  work:
    type: noul
    instructions: The message asks for work to be done outside this conversation, on the web, in a browser, on the computer, in the terminal or on files, or for such work to go on, rather than for an answer the conversation can give from what it already knows.
    criteria:
      true: A page to read, a price or weather to look up, a file to write or change, a command to run, a document to produce, a search to make.
      false: A question the conversation answers from its window or memory, a remark, a greeting, a thank-you, a correction of wording, a preference stated for later.
  continuation:
    type: noul
    instructions: The message refines, corrects or continues one of the open tasks named in the state, rather than starting something new.
    criteria:
      true: It answers a question a task asked, changes a detail of a running request, asks for the next step of a task that just ended, or refers to a task by its subject.
      false: No task is open, or the message is about a different subject from every open task.
  several:
    type: noul
    instructions: The message holds several independent requests that could each be done on their own, not one request with several parts.
    criteria:
      true: Two or more subjects joined by "and", "also" or a list, none depending on another's result.
      false: One request, or steps of one request that depend on each other.
---
A message to the conversation is offered for triage. The conversation answers from its window what needs no work; work runs as a task of its own; a message about a running task goes to that task; several independent requests are several tasks. Judge from the message, the open tasks and the recent exchange alone, never from what the conversation might prefer to do.
