/**
 * Return a named message without model inference.
 * @param {{name: string}} input
 * @returns {{message: string}}
 */
export function echo(input) {
  return {message: `Hello, ${input.name}!`}
}

echo.description = 'Return a named message without model inference.'
echo.input = {
  type: 'object',
  additionalProperties: false,
  required: ['name'],
  properties: {name: {type: 'string'}},
}
echo.output = {
  type: 'object',
  additionalProperties: false,
  required: ['message'],
  properties: {message: {type: 'string'}},
}
