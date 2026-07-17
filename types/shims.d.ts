// Ambient shims for runtime deps whose type packages the machine does
// not install at the root (the app/ workspace carries React's own).
// The machine runs from source; these keep `tsc --noEmit` honest without
// pulling @types it never ships.
declare module 'pg';
declare module 'react';
