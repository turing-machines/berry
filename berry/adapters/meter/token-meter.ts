import type { Meter, MeterReading } from "../../ports/meter.ts"
import type { ModelRef, ModelUsage } from "../../ports/model.ts"

/**
 * The default meter (§10.20): raw tokens, one accumulator. Spend is
 * input + output — reasoning is the provider's informational share of
 * output, never billed twice. The ceiling and the seed are the
 * composition's: a self-hosted machine seeds from the record's own
 * usage fold and ceils from one environment knob; a hosted composition
 * replaces this class whole with its billing client — the machine
 * never learns the difference.
 */
export class TokenMeter implements Meter {
  private spent: number
  private readonly budget: number | null

  constructor(options: Readonly<{ budget?: number | null; seed?: number }> = {}) {
    this.spent = options.seed ?? 0
    this.budget = options.budget ?? null
  }

  record(_model: ModelRef, usage: ModelUsage): void {
    this.spent += usage.input + usage.output
  }

  reading(): MeterReading {
    return { spent: this.spent, budget: this.budget, unit: "tokens" }
  }
}
