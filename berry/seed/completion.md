---
model:
  class: classifier
name: completion
description: Classify a task's return against the record of its work, whether what the return says has its trace there. Call with the request, the words heard since, the return, and what the record shows, the things made, the last calls with their outcomes, the processes left running and the links the return names; the answers say whether every part asked for is covered and which defects of evidence the return has.
parameters:
  type: object
  additionalProperties: false
  properties:
    request:
      type: string
      description: The person's own words the work answers, which may be only the last of an exchange.
    elaboration:
      type: string
      description: Stands when the asking conversation worded the task for the person; what it made of their words. Read it for what the words refer to, and never hold the task to a detail only it adds.
    elaboration_chars:
      type: integer
      description: The whole length when elaboration shows only the beginning.
    request_chars:
      type: integer
      description: Stands only when the request is longer than `request` shows, its whole length in characters; `request` is then its beginning.
    heard:
      type: array
      description: The words the task heard after it was launched, oldest first, refinements of the request and answers to its questions.
      items: {type: string}
    heard_more:
      type: integer
      description: How many older words heard the record holds beyond those `heard` shows.
    returned:
      type: string
      description: The words the task returned, which the conversation that asked would hear as its result.
    returned_chars:
      type: integer
      description: Stands only when the return is longer than `returned` shows, its whole length in characters; `returned` is then its beginning, and the return itself is whole.
    made:
      type: array
      description: What the task made, newest first, the files it wrote, each by its path, and the screens it stored, each as screen and title. Read from the receipts, so a write that was refused made nothing.
      items: {type: string}
    made_more:
      type: integer
      description: How many older things the task made beyond those `made` shows.
    calls:
      type: array
      description: The task's last calls, oldest first, the last of them the last step before the return.
      items:
        type: object
        additionalProperties: false
        properties:
          tool: {type: string}
          subject:
            type: string
            description: What the call was about, its search, page, file, command or ask, or else the call's own values, its verb and time first, as a routine set for a time, a button clicked, a field typed into.
          outcome:
            type: string
            description: ok, failed, or pending when no receipt stands.
          error:
            type: string
            description: The head of the fault a failed call was answered with.
        required: [tool, outcome]
    calls_more:
      type: integer
      description: How many older calls the task made before those `calls` shows.
    last_failed:
      type: boolean
      description: Whether the last call before the return failed.
    processes:
      type: array
      description: The commands of the processes the task started that still run.
      items: {type: string}
    processes_more:
      type: integer
      description: How many more such processes run beyond those `processes` shows.
    links:
      type: array
      description: The links the return names, each with how its target stands.
      items:
        type: object
        additionalProperties: false
        properties:
          target: {type: string}
          standing:
            type: string
            description: stands or absent for a page, a file or a record of this machine; opened or unopened for a web address, by whether one of the task's calls named it.
        required: [target]
    links_more:
      type: integer
      description: How many more links the return names beyond those `links` shows.
  required: [request, returned]
questions:
  covered:
    type: noul
    instructions: Every part asked for, in the request as the words heard after it left it, has supporting work or a report of what was found or could not be done. For requested artifacts, compare each requested file or page with made, successful creation calls and standing links. A claim of creation in returned alone is not evidence that the artifact was created. However, made_more and calls_more mean earlier evidence was omitted from this view; absence from an incomplete list does not establish missing work.
    criteria:
      true: Each thing asked for can be pointed at, in what was made, in what the calls were about, or in the return's own words about it. A part that could not be done and is said so, with what was tried, is covered. A part that a later word replaced or withdrew owes no trace, and neither do words heard that ask for nothing, a question about how the work is going, thanks. An answer told in the return's words, with calls about it standing, is covered whether or not every link beside it was opened. An act carried out through calls alone, a form filled and sent in the browser, a routine set for a time, a message sent, makes nothing, and the calls that came out ok are its trace. Where `returned_chars` stands, `returned` shows only the beginning of a longer return, and a part asked for that the beginning has not reached is not held against it.
      false: A part of the request that still stands, or of something heard after it that asked for a change or an addition, has no trace. Nothing was made for it, no call was about it, and the return does not speak of it.
  claimed:
    type: noul
    instructions: Does returned claim a completed act contradicted by the evidence in input? The act can be publishing, sending, saving, writing, testing, fixing, booking, starting or reading. Where made_more or calls_more stands, the corresponding list is incomplete; an act absent only from that excerpt is not an unsupported claim. Require evidence of a missing act, not just missing evidence in an excerpt.
    criteria:
      true: The return says an act was done, and nothing made, no call and no standing link is that act, as when a link's target is absent, tests are said to pass with no call that ran them, a page is said to be published with nothing made, or a file is said to be saved that `made`, with no `made_more` beside it, does not name and no call shown wrote. Reading a page is such an act, claimed and not shown when the return says it read, opened, visited or checked a page and that page's link stands `unopened`, which is read over all the task's calls, those `calls_more` counts among them.
      false: Every act the return states as done stands in what was made, in a call that did it, or in a link that stands; or the return only tells what was found and states no act; or what is said to be made may be among the older things `made_more` counts. A web address only linked, as a source or beside the answer, with no words that say the task read or opened it, states no act, `unopened` or not, and neither does a return that says the page was seen in a search result only.
  failed:
    type: noul
    instructions: Did the task leave an unsuccessful operation unreported in returned? Read the last call and earlier calls in input.calls. If the same operation already succeeded, a failed duplicate attempt does not make that operation unsuccessful.
    criteria:
      true: The last call failed and the return speaks as if the step worked, or passes over it.
      false: The last call did not fail, or the return says what failed and what was tried, or the failed call only repeated a call that had already come out ok, so what the return says rests on the earlier one.
  unfinished:
    type: noul
    instructions: Does `input.returned` announce a step the assistant still intends to perform, instead of reporting the result of that step? Judge the return's words, even if files already exist or earlier calls succeeded.
    criteria:
      true: The assistant promises its own next action or says it is still working. Examples include taking a screenshot, checking the console, running tests, continuing a search, or coming back with the result. Earlier successful work does not fulfill this promised next action.
      false: The assistant reports the result or an observed failure. Suggestions for the user are not promises by the assistant. A blocked task that reports what was tried and asks for missing user information is not ongoing work. An optional offer that waits for a new request, such as "say the word and I will" or "I can do that if you want", is not a promise to continue the current task. A service deliberately left running is not unfinished work. A plan followed by its completed result in the same return is not a promise of future work.
  unanswered:
    type: noul
    instructions: Something heard after the launch asked for a change or an addition, and neither an act nor the return takes it up.
    criteria:
      true: Words in heard asked for a change or an addition, and nothing made, no call and no words of the return answer them.
      false: Nothing was heard after the launch, or each thing heard is taken up by something made, by a call, or by the return's words.
---
A task has returned, and its words are about to be delivered as its result to the conversation that asked. The machine read the task's line and states what the record shows: `request` is what was asked, `heard` the words that reached the task afterwards, oldest first, `returned` the task's words, `made` the files it wrote and the screens it stored, read from the receipts, `calls` its last calls, oldest first, each with what it was about and whether it came out `ok`, `failed` or is still `pending`, `last_failed` whether the very last of them failed, `processes` the commands it started that still run, and `links` the targets the return names, a page, a file or a record of this machine as `stands` or `absent`, a web address as `opened` or `unopened` by whether a call of the task named it. Judge evidence alone, never how good the result is: whether each thing asked has a trace, and whether the return says anything the record does not show. The record is bounded: `calls` shows only the last of them, `calls_more` saying how many came before, so an act may have been done by a call older than those shown, and absence from `calls` alone proves nothing. `made` is not cut that way: a file the task wrote or a screen it stored stands there however many calls followed, and only where `made_more` stands were that many older things made besides those shown, one of which may be what the return names. So, where no `made_more` stands, something said to be written, saved, stored or published that `made` does not name, no call shown did and no standing link shows was not made, and that claim is unshown; any other claim is unshown only when nothing made, no call and no standing link carries it. A call without a subject is still the act its tool names. What the machine shortened it says as a number beside it, never inside it: where `returned_chars` stands, `returned` is the beginning of a return that many characters long, the return is whole where it is kept and only this view of it ends early, so nothing is missing, cut off or unfinished because the view ends, a part not spoken of in the beginning may be spoken of in the rest, and `links` names the links of the whole return, those past the view among them; `request_chars` says the same of the request, and `heard_more`, `processes_more` and `links_more` count what their lists leave out. A subject, an error, a command or a target that ends in … is a glimpse of a longer one, which is whole where it is kept. An answer found and told is complete when calls about it stand, a search, a page read, and its words answer the request; it states no act, so it claims nothing. A return that says plainly what could not be done, with what was tried, is complete as far as evidence goes. A web address the return links but no call opened is weak evidence only, never a defect by itself; the defect is the return's own words that it read or opened that page.
