const MEDIA_TYPE = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/

export const mediaType = (value: string): string => {
  if (!MEDIA_TYPE.test(value)) throw new Error(`invalid media type: ${value}`)
  return value
}
