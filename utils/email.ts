export const mailAddress = (value: unknown): value is string => typeof value === 'string' && value.length <= 320 && /^[^\s@<>,]+@[^\s@<>,]+\.[^\s@<>,]+$/.test(value)
