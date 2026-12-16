/**
 * Calculate two independent results through child routines.
 * @param {number[]} input
 */
export async function calculate(input, ctx) {
  const handles = await Promise.all([ctx.call('./sum.mjs#sum', input), ctx.call('./maximum.mjs#maximum', input)])
  const [sum, maximum] = await Promise.all(handles.map(handle => handle.wait()))
  if (sum.status !== 'completed' || maximum.status !== 'completed') throw Error('Calculation failed')
  return {sum: sum.value, maximum: maximum.value}
}
