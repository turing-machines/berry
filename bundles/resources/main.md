---
name: resource_report
description: Calculate a report from the immutable table packaged with this agent.
language: javascript
tools:
  - read_resource
output:
  type: object
  properties:
    items:
      type: integer
    total:
      type: number
  required:
    - items
    - total
  additionalProperties: false
---
export default async function (_, tools) {
  const resource = await tools.read_resource({uri: 'file:///table.json', encoding: 'utf8'})
  const rows = JSON.parse(resource.parts[0].text)
  return {items: rows.length, total: rows.reduce((sum, row) => sum + row.amount, 0)}
}
