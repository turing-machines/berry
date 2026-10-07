---
name: workspace-verify-jev
description: Complete a workspace task with the shipped workspace routine, observe the result in a separate context, decide by classification whether a requirement is unmet and repair it once.
language: javascript
input:
  type: string
tools:
  - workspace_task
  - observe_work
  - decide_jev
---
import {solveObserveRepair} from './chain.mjs'

export default (task, tools) => solveObserveRepair(task, tools, tools.decide_jev)
