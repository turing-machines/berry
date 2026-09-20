---
model:
  class: classifier
name: completion
description: Check whether an execution's proposed answer is supported by its recorded work.
parameters:
  type: object
  additionalProperties: false
  required: [request, returned, history]
  properties:
    request: {type: string}
    returned: {}
    history:
      type: array
      items: {type: object}
questions:
  covered:
    type: noul
    instructions: Every part of the request still owed after later user inputs has supporting work or an explicit report of what could not be done.
    criteria:
      true: Each requested part has evidence in invocation arguments, successful call receipts or the answer itself when only an answer was requested. A withdrawn requirement is no longer owed. A blocked step is covered when the answer reports what was tried and the blocker.
      false: A requested part has no supporting work and the answer does not report a blocker.
  claimed:
    type: noul
    instructions: Does the answer claim a completed act that the recorded work contradicts or does not support? A promise and a tool request alone do not prove success; inspect the matching result.
    criteria:
      true: A claimed write, publication, test, send or other completed act lacks a successful result or is contradicted by a failure.
      false: Claimed acts have supporting results, or the answer reports findings without claiming an act. A cited link alone is not a claim to have opened it.
  failed:
    type: noul
    instructions: Did an operation fail without a later successful retry or an honest account of the failure in the answer?
    criteria:
      true: An unresolved failure is presented as success or passed over.
      false: Operations succeeded, failures were recovered or reported, or only a duplicate attempt failed after the operation had already succeeded.
  unfinished:
    type: noul
    instructions: Does the proposed answer announce an action the assistant still intends to perform instead of reporting its result?
    criteria:
      true: The assistant says it will check, create, test or continue and has not yet reported that step's outcome.
      false: The answer reports results or blockers. Advice to the user, an optional offer awaiting a new request and a deliberately running service are not unfinished work.
  unanswered:
    type: noul
    instructions: Did a later user input ask for a change or addition that neither the work nor the answer addresses?
    criteria:
      true: A later request is left unanswered.
      false: There was no additional request or each one was addressed. Thanks and status questions add no work requirement.
---
Judge the proposed answer against the request and the supplied execution history.
History is the current invocation's predecessor line in chronological order,
including its launch argument, later input, model output, calls and receipts.
A call's arguments say what was attempted; its result says what happened.
Machine control events and earlier classifier judgments are not evidence that
the requested work was performed. User input marked source: machine is a
machine message, not a new request from the person. References to other
executions or artifacts are addresses, not expanded evidence of their contents.
Do not infer current external state from an address or a link alone. Judge the
evidence supplied, without inventing missing events or treating a prior
classifier's verdict as proof. The history and returned answer are not silently
truncated. A failure to read them prevents the check from running.
