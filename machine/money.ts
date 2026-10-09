// Decimal USD arithmetic preserves supplier precision. No floating-point
// multiplication, inferred units or currency conversion enters accounting.
export function decimal(value: string): {units: bigint; scale: number} {
  if (!/^\d+(\.\d+)?$/.test(value) || value.length > 128) throw new Error('Expected a nonnegative decimal amount of at most 128 characters')
  const [whole, fraction = ''] = value.split('.')
  return {units: BigInt(whole! + fraction), scale: fraction.length}
}
export function format(units: bigint, scale: number): string {
  const text = units.toString().padStart(scale + 1, '0')
  return scale ? (text.slice(0, -scale) + '.' + text.slice(-scale)).replace(/\.?0+$/, '') : text
}
export function addUSD(left: string, right: string): string {
  const a = decimal(left), b = decimal(right), scale = Math.max(a.scale, b.scale)
  return format(a.units * 10n ** BigInt(scale - a.scale) + b.units * 10n ** BigInt(scale - b.scale), scale)
}
export function atLeastUSD(left: string, right: string): boolean {
  const a = decimal(left), b = decimal(right), scale = Math.max(a.scale, b.scale)
  return a.units * 10n ** BigInt(scale - a.scale) >= b.units * 10n ** BigInt(scale - b.scale)
}
export function subtractUSD(left: string, right: string): string {
  const a = decimal(left), b = decimal(right), scale = Math.max(a.scale, b.scale)
  const units = a.units * 10n ** BigInt(scale - a.scale) - b.units * 10n ** BigInt(scale - b.scale)
  if (units < 0n) throw new Error('A monetary reservation cannot become negative')
  return format(units, scale)
}
export function multiplyUSD(amount: string, quantity: string): string {
  const a = decimal(amount), b = decimal(quantity)
  const result = format(a.units * b.units, a.scale + b.scale)
  if (result.length > 128) throw new Error('Calculated amount exceeds the supported decimal precision')
  return result
}
