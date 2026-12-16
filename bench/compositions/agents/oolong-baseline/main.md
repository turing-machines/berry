---
name: solve
description: Semantically classify all incident reports, count active classes, and enumerate all matching cross-incident pairs.
inputSchema:
  type: object
  additionalProperties: false
  required:
    - prompt
  properties:
    prompt:
      type: string
outputSchema:
  type: object
  additionalProperties: false
  required:
    - counts
    - pairs
  properties:
    counts:
      type: object
      additionalProperties: false
      required:
        - memory_leak
        - deadlock
        - clock_skew
        - auth_bypass
      properties:
        memory_leak:
          type: integer
          minimum: 0
        deadlock:
          type: integer
          minimum: 0
        clock_skew:
          type: integer
          minimum: 0
        auth_bypass:
          type: integer
          minimum: 0
    pairs:
      type: array
      items:
        type: array
        minItems: 2
        maxItems: 2
        items:
          type: string
tools:
  - files_list
  - files_search
  - files_read_text
---
Follow `prompt` carefully.

Procedure:
- List and read EVERY incident file in `incidents/`.
- Exclude any incident that states it was retracted (chaos drill or synthetic staging replay).
- Infer the latent root-cause class (`memory_leak`, `deadlock`, `clock_skew`, or `auth_bypass`) purely from the described symptoms.
- Compute the exact count per class across active incidents.
- Enumerate EVERY unordered pair `[idA, idB]` (`idA < idB`, using exact IDs like `INC-001`) of active incidents that share the SAME class, SAME region, and occurred at least 14 days apart (`|dateA - dateB| >= 14`).
- Sort `pairs` lexicographically by `[idA, idB]` with no duplicates.
