---
name: evidence_scope
kind: generation
description: Select the first source action for a research request.
outputSchema:
  anyOf:
    - type: object
      additionalProperties: false
      required: [query]
      properties:
        query: {type: string, minLength: 1, maxLength: 4096, description: A focused public search query in the language of the relevant sources.}
    - type: object
      additionalProperties: false
      required: [instruction, openSuppliedLinks]
      properties:
        instruction: {type: string, minLength: 1, description: Exact words in the user's question directing analysis of supplied material or restricting access.}
        openSuppliedLinks: {type: boolean, description: Whether the supplied URLs may be opened under that instruction. False for offline or file-only work.}
---
Select a source action for the researcher. The question is the subject of that decision.
For ordinary research, formulate the first public query. A named publication, year, institution or
person identifies evidence to find. Only the links and files in the request have been supplied.
Start from clues the reader actually supplied. Keep a hypothesized date, identity or answer out
of the query when it would preselect the result. Quote literal names that could be read as search
operators. Keep private file contents, names and identifiers out of the query.

For a request to analyze the supplied material itself, or an explicit restriction on outside sources,
copy the exact contiguous words of the instruction from the question. Set openSuppliedLinks to true
only if URLs were actually supplied and may be opened. Honor restrictions even when an expected attachment is missing.
If the reader asks for additional sources, use public search unless they forbid it.
