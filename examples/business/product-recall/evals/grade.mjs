import {assess} from './conversation.mjs'

/**
 * @param {object} argument
 * @returns {object}
 */
export function grade(argument) {
  const {input, parameters, evidence} = argument
  const grade = assess(input, parameters, evidence.case)
  return {status: grade.passed ? 'pass' : 'fail', evidence: ['case'], explanation: JSON.stringify(grade)}
}
