// The system clock — the host's real time behind the clock port
// (core/clock/port.ts). The ONE place the wall clock is read for
// anything that lands on a log; composition roots mount it, planes
// receive it. Epoch milliseconds UTC — the machine's time dialect.
export const systemClock = { id: 'system', now: () => Date.now() };
