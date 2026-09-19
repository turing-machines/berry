import { Image } from "react-native"

export { Image as ImageView } from "react-native"
/** A picture's own size, asked the way the platform loads it: the browser holds the session by itself. */
export const imageSize = (uri: string): Promise<Readonly<{ width: number; height: number }>> => new Promise((resolve, reject) => Image.getSize(uri, (width, height) => resolve({ width, height }), reject))
