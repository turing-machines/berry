# Troubleshoot a run

If a package cannot start, read `berry.json`. Check that the selected file exists and exports the named function. Run `berry check . --json`, then exercise the package with the original input. A packing check alone cannot reveal a missing host operation or a model refusal. [Troubleshooting](/troubleshooting)

If a child call fails, inspect its status and value before using the result. If a session is waiting for input, send the message to that same session. After a lost reply, reuse its original request identity and inspect History before repeating an external effect. [Sessions](/sessions) · [Recovery](/recovery)
