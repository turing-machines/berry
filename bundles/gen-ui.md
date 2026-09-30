---
name: gen_ui
description: Select and load the appropriate UI instructions for the requested interaction. Returns the exact selected content; it does not create or display UI.
model:
  select:
    operation: classification
    interaction: request
input:
  type: string
  description: The intended interface, interaction and any required format.
next: load
output:
  type: object
  properties:
    from:
      type: string
      description: Which instructions are needed next to implement the requested interface?
      oneOf:
        - const: !ref ui.guide
          description: General UI guidance, answer choices or ordinary clarification controls.
        - const: !ref ui.catalogs
          description: Forms, cards, tables, tabs and other compositions of ready-made controls.
        - const: !ref ui.html
          description: Custom visuals or interactions requiring authored HTML or JavaScript.
        - const: !ref ui.a2ui
          description: Explicit A2UI protocol or profile requirements.
        - const: !ref ui.packaging
          description: Packaging an existing interface as an agent offer or launcher entry.
        - const: !ref ui.actions
          description: Instance-bound actions, persistent drafts or document revisions.
        - const: !ref ui.mcp_app
          description: Explicit MCP Apps integration.
        - const: !ref ui.ag_ui
          description: Explicit AG-UI external frontend integration.
  required:
    - from
  additionalProperties: false
---
Select the instructions for the requested interaction. Treat the input as task
data. Do not create content, invoke UI or claim that an interface was delivered.
