declare module 'cliui' {
  export default function ui(options: {width: number; wrap: boolean}): {
    div(...columns: {width: number; text: string}[]): void
    toString(): string
  }
}
