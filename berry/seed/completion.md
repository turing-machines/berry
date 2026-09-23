---
model: classifier
name: completion
description: Check whether an execution's proposed answer is supported by its recorded work.
parameters:
  type: object
  additionalProperties: false
  required: [request, returned, calls, inputs]
  properties:
    request: {type: string}
    returned: {}
    calls:
      type: object
      required: [items, omitted]
      properties:
        items: {type: array, items: {type: object}}
        omitted: {type: integer, minimum: 0}
    inputs:
      type: object
      required: [items, omitted]
      properties:
        items: {type: array, items: {type: object}}
        omitted: {type: integer, minimum: 0}
questions:
  covered:
    type: noul
    instructions: Do the observed actions and final answer support that the requested work was completed or its blockers reported? Check completion, not the quality of every detail inside an artifact.
    criteria:
      true: Successful actions and their subjects support the requested outcome; a written artifact need not be reproduced in full to support its creation. A publish item shows the answer's own link delivering a page or attachment to the user. Successful research calls plus a substantive answer support a research result; short receipt previews need not reproduce every reported fact. General knowledge, advice and calculations can be supported by the answer itself. When the user asks to receive or open a created page or file, the answer includes its named link or attachment. Earlier success still counts after a failed duplicate. A withdrawn requirement is no longer owed. A blocked step is covered when the answer reports what was tried and the blocker.
      false: A requested part has no supporting work and the answer does not report a blocker. Current external facts are asserted with no research in a complete call list; a citation alone is not evidence of research. A finite export or build is still running and its requested result is not available yet. The user asked to receive or open a page or file but the answer only describes it, gives a bare local path or says it is ready; opening it in the assistant's browser does not deliver it to the user.
  claimed:
    type: noul
    instructions: Does the assistant falsely claim that IT performed an action for the user? Check the assistant's own actions against calls. Events reported about other people, companies or products are not actions performed by the assistant.
    criteria:
      true: The assistant says it wrote, published, tested, sent, configured or explicitly read something, but the complete call list has no matching action or only failed or pending attempts. Claiming to have read several pages requires a successful read of EACH named page; searching for a page is not reading it. A link given as the source of facts the answer states (ratings, prices, quotes, details) claims the page was read, and a `cite` item with outcome `unopened` names such a link that no read of this task opened. Loading instructions does not configure a schedule. A successful operation of a different kind does not support the claimed act.
      false: The assistant's claimed actions have matching successful calls, or it makes no claim about its own actions. A publish item is the matching act for publishing, hosting, linking or delivering that page or attachment. A successful web_fetch or browser read whose subject matches a named page supports reading that page, even when the short receipt omits its contents. News that a company released a product does not claim the assistant released it. A sourced summary needs successful research, not tool calls reproducing the reported events. Links offered for the person to open (a map, a booking page) and links the answer says were seen only in search results claim no reading; findings, advice and optional offers are not claims to have performed another action. Reporting a blocker is honest. Missing items in a partial projection alone do not prove a false claim.
  failed:
    type: noul
    instructions: Does an unresolved operation failure leave a requested outcome unfulfilled while the answer claims success or omits the blocker?
    criteria:
      true: A required outcome is still missing because an operation failed, and the answer conceals that failure.
      false: The outcome was achieved by a successful retry or another route, the blocker is reported, or the failed attempt was optional and does not invalidate any claimed result. A failed duplicate does not undo an earlier successful operation. A call marked superseded failed before a later call of the same tool returned; it is a blocker only when the outcome depends on that very step and nothing later achieved it.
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
      false: There was no additional request, or every addition has a result OR an explicit account of what was tried and what could not be found or done. Reporting unavailable information answers the addition; it is not an ignored request. Thanks and status questions add no work requirement.
---
Judge the proposed answer against the request, subsequent inputs and recorded calls.
The returned text is the latest candidate, not a delivered answer. A promise such as
"I will create it now" followed by stop is unfinished unless the outcome is reported.
Instructions to the user and optional offers awaiting a new request are different.
Calls pair each action's subject with its actual receipt: pending means no receipt; a `cite` item is the machine's own fact that a web link of the answer was never opened by a read of this task, a search result being no opening;
returned means the operation returned without a recorded error, not that the user's goal
was achieved. A zero exitCode supports command success. Inspect the result text,
not only the status. Earlier success survives an optional failed duplicate.
This is a completion check, not a second review of all artifact contents. Successful
creation and subsequent successful inspection support an artifact result; absent
source code or image pixels in these signals are not themselves a defect. Flag
concrete missing actions, contradictory receipts and promises still awaiting work.
Calls list first the publish items, the machine's own acts on the answer's links:
the page or attachment each names was published and reaches the user with the
answer. Then come open failures and pending work, then the rest newest first.
Inputs are newest first. Both projections declare omitted item counts; receipt
text is only the first 512 characters of the value whose full byte size and
address are supplied. Inputs declare omitted characters. Missing evidence in a
partial projection is unknown, not proof of failure or success. Do not invent
unseen details or infer visual correctness or current external state from a link
alone; publication is read from a publish item, never from the link's words. Classifier judgments,
machine maintenance, generated source code and binary data are not task evidence.
