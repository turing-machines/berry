// Metrics are a FOLD over the
// exhaust: counters fold the one fact stream — the machine's glass —
// and gauges are sampled at scrape time from a caller-supplied reading;
// nothing here is a record, nothing depends on it, and the fold is
// pure (core: no clock, no I/O — rendering is the adapter's moment).
// Rendered as Prometheus text because that is the format the world's
// collectors already speak.
export class Metrics {
    #events = new Map(); // event name -> count

    // One glass event in — the fold's whole step.
    fold(event: any) {
        this.#events.set(event, (this.#events.get(event) ?? 0) + 1);
    }

    // Prometheus text. gauges — the machine's live readings, sampled by
    // the caller AT scrape ({ name: value }); they are views, never
    // accumulated here.
    render(gauges = {}) {
        const lines = [
            '# HELP ratchet_events_total Machine glass events, folded since boot.',
            '# TYPE ratchet_events_total counter',
        ];
        for (const [event, count] of [...this.#events.entries()].sort()) {
            lines.push(`ratchet_events_total{event="${event}"} ${count}`);
        }
        for (const [name, value] of Object.entries(gauges)) {
            if (!Number.isFinite(value)) continue;
            lines.push(`# TYPE ratchet_${name} gauge`, `ratchet_${name} ${value}`);
        }
        return lines.join('\n') + '\n';
    }
}
