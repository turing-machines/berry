---
kind: classification
outputSchema:
  type: string
  oneOf:
    - {const: specialist, description: The reported circumstances meet a specialist referral trigger in the intake rules.}
    - {const: evidence_request, description: Required evidence is missing and no specialist referral takes precedence.}
    - {const: standard_intake, description: The file is complete for ordinary intake under the supplied rules.}
---
Apply the supplied intake rules to the loss report and evidence list. A third
party's allegation may trigger referral even when it does not establish liability.
