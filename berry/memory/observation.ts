/** Diagnostics have no authority over a transition, including its failure. */
export const observeSafely = <T>(observe: ((event: T) => void) | undefined): ((event: T) => void) | undefined =>
  observe === undefined ? undefined : (event) => {
    try { observe(event) } catch { /* observation cannot change execution */ }
  }
