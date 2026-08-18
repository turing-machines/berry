import { useEffect, useState } from "react"
import AsyncStorage from "@react-native-async-storage/async-storage"

/** One persisted string per key — presentation memory only; nothing of
 * the machine lives on the client. */
export const usePersistent = (key: string, fallback: string): [string, (value: string) => void] => {
  const [value, setValue] = useState(fallback)
  useEffect(() => {
    void AsyncStorage.getItem(key).then((held) => {
      if (held !== null && held !== "") setValue(held)
    })
  }, [key])
  return [
    value,
    (next) => {
      const held = next === "" ? fallback : next
      setValue(held)
      void AsyncStorage.setItem(key, held)
    },
  ]
}
