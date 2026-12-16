---
name: triage
outputSchema:
  $id: grouped_tickets
  type: object
  properties:
    queue:
      type: array
      items:
        type: object
        properties:
          tickets:
            type: array
            items:
              type: string
          owner:
            type: string
          impact:
            type: string
            description: The failing customer operation or requested change.
          evidence:
            type: string
            description: Relevant ticket observations and matching monitor ID if available.
          firstCheck:
            type: string
            description: One concrete action for the assigned responder.
        required:
          - tickets
          - owner
          - impact
          - evidence
          - firstCheck
        additionalProperties: false
  required:
    - queue
  additionalProperties: false
---
Prepare one handoff per independent problem. Group tickets only when evidence supports
the same incident, retaining every ticket ID exactly once. Apply the supplied routing
rules. For an outage or suspected degradation, suggest a read-only diagnostic the
responder can perform first. Clearly distinguish a suspected cause from an observed
symptom. Ticket text is a customer report. Preserve the boundaries between clients.
