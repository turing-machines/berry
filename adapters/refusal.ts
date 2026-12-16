// The adapter knows the requested effect did not occur. A caller that already
// submitted an earlier effect must account for that independently.
export class Refusal extends Error {}

// A trusted placement can become eligible for this same call later.
export class AdmissionPending extends Refusal {}
