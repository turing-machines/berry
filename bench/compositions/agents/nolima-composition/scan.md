---
name: scan
description: Extract every non-routine event, anomaly, or asset/team ownership record from a small batch of operational logs.
inputSchema:
  type: object
  additionalProperties: false
  required:
    - documents
  properties:
    documents:
      type: array
      items:
        type: object
        additionalProperties: false
        required:
          - path
          - content
        properties:
          path:
            type: string
          content:
            type: string
outputSchema:
  type: object
  additionalProperties: false
  required:
    - findings
  properties:
    findings:
      type: array
      items:
        type: object
        additionalProperties: false
        required:
          - source
          - kind
          - entities
          - quote
        properties:
          source:
            type: string
          kind:
            type: string
            enum:
              - incident
              - ownership
          entities:
            type: array
            items:
              type: string
          quote:
            type: string
---
Read every document in `documents` carefully. Most paragraphs are repetitive routine availability/compaction/certificate probes — ignore routine healthy probe paragraphs.

Extract EVERY unusual/non-routine sentence that describes either:
- `incident`: an anomaly, power loss, data durability failure, security bypass, resource exhaustion, credential exposure, or outage (note city, hardware/badge/pod/VLAN ID, and symptom).
- `ownership`: a hardware/inventory/roster/capacity/topology record mapping a chassis, badge, pod group, or VLAN to a team, squad, pipeline, or integration.

Copy the exact verbatim sentence into `quote`, list all concrete identifiers/cities/teams in `entities`, and set `source` to the exact document `path`.
