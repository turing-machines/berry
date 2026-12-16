---
kind: classification
outputSchema:
  type: string
  oneOf:
    - {const: proposed, description: The change addresses the stated issue and preserves unrelated behavior and validation.}
    - {const: needs_review, description: The candidate misses the issue or introduces an unrelated behavior change.}
---
Compare the public interface and observable behavior for inputs covered by the
stated contract. Use replay evidence when supplied. Choose needs_review when
you can identify a concrete requirement the edit violates, an unrelated change,
or a supported input on which the candidate would fail. Judge equivalent
implementations by their behavior. The caller retains the final review decision.
