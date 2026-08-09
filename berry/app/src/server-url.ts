/** The one address of the machine this surface drives. A module-level
 * constant, defined once: two spellings of it would be two machines. */
export const serverUrl = process.env.EXPO_PUBLIC_BERRY_URL ?? "http://127.0.0.1:4400"
