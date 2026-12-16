---
name: inspect
description: Extract concrete parameter claims with verbatim quotes from a small batch of active documents.
inputSchema:
  type: object
  additionalProperties: false
  required:
    - documents
    - queries
  properties:
    documents:
      type: array
      items:
        type: object
        additionalProperties: false
        required:
          - path
          - supersedes
          - content
        properties:
          path:
            type: string
          supersedes:
            type:
              - string
              - 'null'
          content:
            type: string
    queries:
      type: array
      items:
        type: object
        additionalProperties: false
        required:
          - entity
          - field
        properties:
          entity:
            type: string
          field:
            type: string
outputSchema:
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
          - supersedes
          - facts
        properties:
          path:
            type: string
          supersedes:
            type:
              - string
              - 'null'
          facts:
            type: array
            items:
              type: object
              additionalProperties: false
              required:
                - entity
                - field
                - value
                - quote
              properties:
                entity:
                  type: string
                field:
                  type: string
                value:
                  type: string
                quote:
                  type: string
---
Inspect each supplied active document in `documents` carefully and extract EVERY concrete production policy, quota, limit, timeout, pricing rate, TLS/version requirement, or retention parameter stated in its text.

Ignore routine background filler about loopback ports, generic retries, and health probes unless a sentence explicitly states a production policy/limit/amendment for a named subsystem parameter (such as those in `queries` or any `gateway`, `sandbox`, `storage`, `billing`, `auth`, `scheduler`, `pool`, `relay`, `browser`, `mail`, `api` production rule).

For every extracted fact:
- `entity`: subsystem name in lowercase (e.g. `gateway`, `sandbox`, `billing`, `storage`, `auth`, `pool`, `relay`, `api`, `scheduler`, `browser`, `mail`).
- `field`: parameter name in `snake_case` matching `queries` where applicable (e.g. `max_payload_mb`, `tls_min_version`, `idle_timeout_sec`, `rate_limit_rpm`, `snapshot_retention_days`, `max_pids`, `egress_bandwidth_mbps`, `wal_checkpoint_mb`, `heartbeat_sec`, `max_frame_kb`, `timeout_sec`, `version`).
- `value`: concise parameter value only (e.g. `16MB`, `TLS 1.3`, `300s`, `$10`, `21 days`).
- `quote`: the exact verbatim sentence copied character-for-character from that document.
