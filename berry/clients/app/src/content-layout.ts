import { createContext } from "react"

/** A child reserves a pending measurement and releases it when laid out or unmounted. */
export const ContentLayout = createContext<(() => () => void) | undefined>(undefined)
