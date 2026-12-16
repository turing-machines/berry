# Examples

For a source checkout, [set up the CLI](../README.md#run-from-source) and [define `berry` in your terminal](../docs/quickstart.md#use-berry-in-your-own-project).

Open the example’s `berry.json` to find its `main` routine and named `entries`. Run `berry run .` from the example directory or select a named entry with `berry run . --export NAME`.
Model examples use the provider configured on the runtime host.

- [Business agents](business/README.md) trace payments in a ledger, extract claim evidence from shipment PDFs, and handle recalls, contract reviews and freight audits.
- [Terminal chat](tui-chat/README.md) runs one prompt with a fullscreen interface or the ordinary session commands. The same conversation can continue after a host restart.
- [Web applications](web-apps/README.md) demonstrate ten browser and server apps that call packaged routines.
- [Web chat agent](web-chat/README.md) opens the same conversation in the browser and CLI, and can search and read web pages.
- [Port summary](port-summary/) waits for an update on the session input port. Run `berry run examples/port-summary` and enter one line. The agent publishes a one-sentence summary and returns it in the final result.
- [Snake](snake-ai/) uses a model to pick the rival snake's next move. Its `selftest` entry checks six apple positions.
