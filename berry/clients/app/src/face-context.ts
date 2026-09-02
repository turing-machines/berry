import { createContext, useContext } from "react"
import type { AddressFace } from "./entry.ts"

/** THE FACE DOORS: the shell states them once — the one classification
 * (entry.ts faceOf over what the page holds), the one opener (the value's
 * own reader by kind), the inspect gesture (the memory screen), and the
 * lazy read of an address the page has not served. Every address link
 * anywhere in the glass reads them here; no surface classifies or routes
 * an address itself. */
export type FaceDoors = Readonly<{
  faceOf: (address: string) => AddressFace
  open: (address: string) => void
  inspect: (address: string) => void
  resolve: (address: string) => void
}>

export const FaceContext = createContext<FaceDoors | undefined>(undefined)

export const useFaces = (): FaceDoors | undefined => useContext(FaceContext)
