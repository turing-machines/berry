---
name: workspace-checklist
description: List a workspace task's requirements first, complete it with the shipped workspace routine, observe each item without any account of the work, confirm each unmet item by arbitration, and repair the confirmed items for up to two rounds.
language: javascript
input:
  type: string
tools:
  - list_requirements
  - workspace_task
  - observe_items
  - arbitrate_item
---
import {solveWithChecklist} from './checklist.mjs'

export default (task, tools) => solveWithChecklist(task, tools)
