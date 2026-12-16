---
outputSchema:
  type: object
  properties:
    lines:
      type: array
      minItems: 1
      items:
        type: string
  required:
    - lines
  additionalProperties: false
---
Make the smallest source change that resolves the reported behavior. Consider zero,
exact-boundary and adjacent inputs where relevant. Preserve the file's public
contract, error handling and unrelated lines. Return the complete candidate as one
string per source line, keeping indentation. Omit Markdown fences and the newline
terminators. A reviewer will apply the patch and run the repository's tests.
