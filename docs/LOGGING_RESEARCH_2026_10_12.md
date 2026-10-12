# Logging research: legacy Berry and platform practice

Date: 2026-10-12. Sources were inspected during this task. Product documentation
describes mechanisms, not measured performance in Berry. Implementation status
and acceptance requirements belong to [Logging](LOGGING.md).

## Legacy findings

The protected `berry/` tree was read, not modified. Its files are evidence;
the new machine has different execution and persistence contracts.

| Source | Useful mechanism | Limitation or decision for the new implementation |
| --- | --- | --- |
| `berry/utils/log.ts` | Logger, per-channel thresholds, lazy fields, JSON lines, stderr/file outputs, 32 MiB rotation with three generations | File stat/append/rename are synchronous. Sink and serialization failures are swallowed. Generic `unknown` payloads can escape review. Keep explicit composition and filtering; replace unbounded/opaque failure behavior. |
| `berry/composition/diagnostics.ts` | Event classifications and paired durations across model, Tool, waiting and process boundaries | Starts are held in an identity map; a missing end lasts until a run ends. Durations follow an injected clock without guaranteeing monotonicity. New operations should own their own duration lifetime. |
| `berry/machine.ts` | Rich routing, launch, call and model observations | Routing requests and some failure reasons use text heads. Truncation is not redaction. Do not transfer these fields to default diagnostic logs. |
| `berry/adapters/models/model-diagnostics.ts` | Attempt count, provider status, header latency, output sizes and token counts; error metadata selected separately from messages | Optional wire capture contains complete bodies and can include secrets. It is outside the requested default logging path. Provider error identifiers also need bounded validation. |
| `berry/cloud/src/composition/log.ts` | Host composition; process start, signal, uncaught exception and exit | Signal listeners affect process termination unless existing shutdown owns them. Uncaught stacks can contain private input. Observe existing lifecycle without introducing a signal owner. |
| `berry/cloud/src/edge/log.ts` | Excludes queries; routes and identities are shortened | Length heuristics leave short secrets intact. New access logs use authored route categories, never transformed request paths. |
| `berry/cloud/docs/logging.md` | Operational examples connect missing metadata to a real cookie-admission failure; stdout remains protocol output | Narrative claims of payload-free logs do not prove every producer complies; inspect call sites and test sentinel secrets end to end. |

In the current tree, `machine/history/history.ts` already distinguishes diagnostic
output from accepted History. `composition/serve.ts` uses stdout for its ready
descriptor. `adapters/stores/file.ts` owns the worker acknowledgement boundary.
`machine/control/control.ts` owns admitted events, attempts and uncertainty.
`cloud/src/timing.ts` already provides a fixed-bucket duration histogram and
`cloud/scripts/serve.ts` measures request lifetimes. These owners should supply
observations directly; logging must not reconstruct authority or add retries.

## External evidence and resulting decisions

| Platform and primary source | Observed practice | Berry interpretation |
| --- | --- | --- |
| [Kubernetes logging architecture](https://kubernetes.io/docs/concepts/cluster-administration/logging/) | Container stdout/stderr, host collectors, configurable file sizes/counts and cluster logging independent of container lifetime | Emit collector-friendly structured stderr for hosted processes. Desktop needs explicit private retention. Berry does not need to own a central collector. |
| [Kubernetes system logs](https://kubernetes.io/docs/concepts/cluster-administration/system-logs/) and [klog v2.130.1 contextual implementation](https://raw.githubusercontent.com/kubernetes/klog/v2.130.1/contextual.go) | Structured logging; context carries names and values through callers | Bind machine/run context once and pass it through actual owner constructors. Avoid ambient mutable context that can mix concurrent machines. |
| [Microsoft ETW](https://learn.microsoft.com/en-us/windows/win32/etw/about-event-tracing) | Providers, controllers and consumers have separate roles. Sessions expose lost events/buffers; bounded buffers can drop observations | Separate producer from transport and retention. Count losses; a missing record does not prove an operation did not happen. Native ETW integration is not necessary for portable JSON logging. |
| [systemd v256 journald configuration](https://raw.githubusercontent.com/systemd/systemd/v256/man/journald.conf.xml) | Persistent/volatile storage, per-service rate limits, reported suppression and storage ceilings | Bounds and suppression must be visible. Preserve earlier failures across ordinary restart and isolate process writers. |
| [systemd journal export](https://systemd.io/JOURNAL_EXPORT_FORMATS/) | Structured fields and distinct realtime/monotonic timestamps with boot context | Use UTC for human correlation and monotonic elapsed time for latency. A process run ID separates restarts. |
| [Apple WWDC20: Explore logging in Swift](https://developer.apple.com/videos/play/wwdc2020/10168/) | The readable transcript explains subsystem/category, task UUIDs, default privacy for interpolated strings, deferred formatting and level-dependent bounded retention | Bind causal IDs and subsystem context, admit safe metadata explicitly and defer disabled formatting. The direct API pages did not expose their detail to this reader; this transcript supplies the checked evidence. No native Apple integration is implied. |
| [Unreal logging](https://dev.epicgames.com/documentation/en-us/unreal-engine/logging-in-unreal-engine) | Categories, verbosity, output devices and structured `UE_LOGFMT` fields | One record format, scoped thresholds and replaceable physical outputs. Diagnostic severity must never terminate Berry. |
| [Unreal tracing guide](https://dev.epicgames.com/documentation/en-us/unreal-engine/developer-guide-to-tracing-in-unreal-engine) | Opt-in channels control tracing cost; duration scopes and analyzers serve performance investigation | Separate inexpensive operational completion events from detailed tracing; provide analysis that connects latency, volume and failures. A log alone is not a CPU profile. |
| [OpenTelemetry log data model](https://opentelemetry.io/docs/specs/otel/logs/data-model/) | Timestamp, severity, resource/scope, attributes and optional trace correlation | Use compatible severity ranges and clear schema fields. Native execution IDs are not W3C trace IDs. JSON compatibility does not imply an OTLP exporter is installed. |
| [MCP logging](https://modelcontextprotocol.io/specification/2025-06-18/server/utilities/logging) | Names include `logger`, `level` and `data`; recommendations include rate limits and removal of sensitive information | `Logger`/logging are established vocabulary. The host logging contract is independent of MCP's client notification capability and grants. |
| [Node process IO](https://nodejs.org/api/process.html#a-note-on-process-io) and [performance hooks](https://nodejs.org/api/perf_hooks.html#perf_hooksmonitoreventloopdelayoptions) | stdout/stderr behavior depends on destination/platform; event-loop delay is independently observable | Do not assume console output is nonblocking. Use finite output buffering and measure observer overhead separately from workload latency. |
| [Pino transports](https://github.com/pinojs/pino/blob/main/docs/transports.md) | Background transport processing and explicit flushing/lifetime concerns | Offloading transport is useful but does not remove data-policy and loss-accounting responsibilities. Adding a package needs demonstrated value beyond the small portable contract. |
| [OpenTelemetry JS exporters](https://opentelemetry.io/docs/languages/js/exporters/) | Standard exporters and processors integrate telemetry with external collectors | Use the maintained SDK if an OTLP destination is later requested. Do not implement OTLP or silently send diagnostics to an external service. |

## Design assessment

Logging libraries solve serialization and transport; they cannot choose Berry's
causal boundaries or safe fields. The first implementation should keep a small
portable logger, compose host outputs explicitly and instrument current owners.
No third-party collector or SaaS account is required. This is a scope decision,
not a claim that a handwritten logger outperforms Pino or OpenTelemetry.

Operational efficiency needs denominator and quality information: queue wait
versus service time, operation count, status, uncertain outcomes, retries,
tokens, cache hits/misses and process load. A low average latency with many
cancelled/unknown operations is not success. Histogram/percentile reports must
identify the observed window and any filtering, dropped records or missing ends.
Never sum concurrent durations as process elapsed time or equate diagnostic
token/cost observations with authoritative billing totals.

Acceptance should inject a failed disk, slow output, overlarge records, hostile
error messages, concurrent executions and a restart. Compare authoritative
History and Usage with logging enabled and disabled. Measure logging overhead
on a fixed isolated workload with the normal host guard; report sample scope
instead of extrapolating to production throughput.
