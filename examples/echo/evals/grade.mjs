/**
 * @param {object} argument
 * @returns {object}
 */
export function grade(argument) {
  const {input, evidence} = argument
  const expected = 'Hello, ' + input.name + '!'
  const outcome = evidence.greeting
  const passed = outcome.status === 'completed' && outcome.value?.message === expected
  return {status: passed ? 'pass' : 'fail', evidence: ['greeting'],
    explanation: 'Expected ' + JSON.stringify(expected) + ', observed ' + JSON.stringify(outcome)}
}
