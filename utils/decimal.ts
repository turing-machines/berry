// Exact nonnegative decimal values; callers supply units and rounding policy.
export function decimal(value: string): {units: bigint; scale: number} {
  if (!/^\d+(\.\d+)?$/.test(value) || value.length > 128) throw new Error('Expected a nonnegative decimal amount of at most 128 characters')
  const [whole, fraction = ''] = value.split('.')
  return {units: BigInt(whole! + fraction), scale: fraction.length}
}
export function format(units: bigint, scale: number): string {
  const text = units.toString().padStart(scale + 1, '0')
  return scale ? (text.slice(0, -scale) + '.' + text.slice(-scale)).replace(/\.?0+$/, '') : text
}
