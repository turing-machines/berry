---
name: workspace-routed
description: Label the task's precision, protection of existing content and verifiability by classification, list its requirements, complete it with the shipped workspace routine, record the readings the work chose where the task left a point open, observe each item independently, and repair, as far as the labels allow, only defects the task's own words fix.
language: javascript
input:
  type: string
tools:
  - classify_precision
  - classify_collateral
  - classify_verifiability
  - list_requirements
  - workspace_task
  - observe_items:
      limits:
        calls: 64
        steps: 160
        concurrency: 1
        timeout: 600000
  - list_decisions
  - arbitrate_reading
---
import {solveRouted} from './routed.mjs'

export default (task, tools) => solveRouted(task, tools)
