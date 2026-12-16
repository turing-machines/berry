---
kind: classification
outputSchema:
  type: string
  oneOf:
    - {const: application, description: A code or library incompatibility requires a change in this service.}
    - {const: build_platform, description: CI infrastructure or the configured toolchain prevented a valid run.}
    - {const: investigation, description: The available run and log do not identify the owner of the failure.}
---
Who should act on the failed or missing target build? Decide from the recorded
run and log. A removed API referenced by source code belongs with the application.
