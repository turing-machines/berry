# Local model server component package

Terminology alignment: 2026-10-05. The installed package, configured service,
model-access resource and accepted transcription call are separate identities
under [Platform terminology](../../docs/TERMINOLOGY.md). This server does not
install an agent; an ASR agent is behavioral bundle content using its capability.

`service/` is a standalone Python 3.12 service. It owns model configuration, artifact
validation, loading, supported backend implementations, batching and capacity.
`client.ts` owns the shared HTTP protocol; `transcription.ts` implements the
finite transcription capability. The client contains no Parakeet decoder or
model-loading configuration. `profile.ts` binds the supported transcription
operation; the ordinary `PackageComponent` activates the selected package, while
ComponentManager owns persisted installation intent and Services owns service
intent. No dependency on the protected legacy tree exists.

`ModelServerTranscription` extends `TranscriptionResource`, which specializes
`ModelResource`. It owns the scoped client and exact model revision. The profile
contributes that object; ModelCatalog publishes its sole authorized, metered Tool
binding. Ordinary code and a model-offered Tool share that binding and Usage.
Reported audio seconds are retained; unsupported or absent prices remain unpriced.
Native prompt routines still use generation/classification semantics; finite ASR
is an ordinary Tool, not a new routine kind. `inference.transcription.v1` is the
retained profile ID, not an InferenceComponent family. Further operations follow the single
[capability plan](../../docs/CAPABILITY_COMPOSITION.md#resource-migration-order).

Configure the server with `INFERENCE_CONFIG`, a JSON object with a `models` list.
Each entry has `id`, `backend`, backend-owned `options`, and `capacity` with
integer `slots`, `batch`, `queue`, `gather_ms`. The initial real backend is
`parakeet`; multiple configured models share the API. Adding a real backend
requires a service implementation and independent validation, not a machine
assembly branch. The controlled embedding fixture proves protocol separation,
not availability or quality of a shipped embedding model.

The Parakeet options are `directory`, `weights_sha256`, `tokenizer_sha256`,
`device` (`cpu` or `cuda`), `threads`, and `quantize` (`none` or CPU `int8`).
Provision exact artifacts first; the server never downloads missing weights or
silently switches devices. Torch thread policy is process-wide and must agree
between Parakeet entries in one server. CUDA requires one execution slot per
model. Configure `INFERENCE_PORT` and a credential through `INFERENCE_KEY`; secret
custody and deployment configuration must keep the credential out of History.

The authenticated API is:

- `GET /ready`: the service has started; this does not prove every model is ready.
- `GET /v1/models`: model readiness, exact revisions, operations and capacity.
- `POST /v1/infer`: `{model, revision, operation, input}`. The server rejects a
  changed model or operation before dispatch. A successful response includes
  `{model, revision, operation, output, usage}`.

Transcription accepts one canonical base64 PCM16 segment: signed little-endian,
mono, 16000 Hz, at most 15 seconds. It returns the original sample count and text.
Segmentation and longer workflows belong to behavior composed inside an agent
bundle and executed through Control. Microphone/device capture is a separate
resource/use contract and is not delivered by this finite HTTP operation. HTTP request and
response bodies are bounded. Cancellation removes queued work; running work
retains capacity until the backend finishes. Neither side automatically replays
an inference after a lost response.

Run the controlled protocol witnesses without model dependencies:

```sh
cd components/model-server/service
PYTHONDONTWRITEBYTECODE=1 python3.12 -m unittest test_service.py
```

These witnesses check protocol, isolation and capacity. They do not measure real
ASR recognition quality or prove a packaged deployment on every host platform.

An optional backend witness selects already provisioned model artifacts:

```sh
BERRY_TEST_MODEL_DIRECTORY=/absolute/path/to/asr \
  PYTHONDONTWRITEBYTECODE=1 python3.12 -m unittest test_service.py
```

The directory contains `parakeet.nemo` and `tokenizer.model`. The witness checks
the published checkpoint digest, loads the real CPU backend through the server
lifespan, submits one second of silence and closes it. It proves loading and
finite computation, not recognition quality. Serialize this heavy test with the
repository's `eval-laptop` resource lease.

The [native audio evaluation](../../evals/README.md#native-audio-and-local-asr)
additionally starts this actual service in an isolated trial, feeds known speech
through real ALSA and the reusable capture/transcription composition, and grades
retained PCM and transcript independently. It selects CPU inference and exact
artifacts explicitly. Its single English excerpt is not a representative ASR
benchmark, hardware acceptance, container installation or a streaming profile.

## Build and install

Select a process package or a self-contained container package. The process
profile requires a provisioned Python 3.12 environment using
`service/requirements.txt` and exact model artifacts. The container profile
supplies those dependencies in its pinned image; Container acquires an absent
repository digest through Docker before starting the service.
Use the exact model revisions observed from the server catalog for the selected
artifacts, device and settings. A capability manifest is a JSON array:

```json
[{"capability":"transcribe","model":"speech","revision":"sha256:<observed-model-digest>"}]
```

From the repository root, encode the program and supported capabilities:

```sh
node scripts/model-server-package.ts /tmp/model-capabilities.json /tmp/model-server.bundle
```

For a CPU container, build with an exact Python base and a model directory
containing `parakeet.nemo` and `tokenizer.model`:

```sh
docker buildx build --load --build-arg PYTHON_IMAGE=python@sha256:<base-digest> \
  --build-context models=/absolute/path/to/asr \
  --iidfile /tmp/model-server-image.id -f components/model-server/Dockerfile components/model-server
node scripts/model-server-package.ts /tmp/model-capabilities.json /tmp/model-server.bundle sha256:<built-image-id>
```

The base argument is required. Direct dependencies and the Parakeet source commit
are pinned; the final image digest identifies the exact artifact, but the build
does not claim fully locked transitive dependencies or byte-for-byte reproducibility.
An image ID addresses an already loaded local image. To distribute a downloadable
stack, publish the image to an OCI registry and package its `repository@sha256:...`
digest. Model licensing and distribution remain the publisher's responsibility.
No registry publication is performed by the package encoder.

The package command prints the file source and integrity digest. Acquire them through
Settings → Add a component package, then select a local instance name such as
`speech_home`. Configure `services.server` using the existing process settings:
`command` is the provisioned Python executable; `environment` supplies
`INFERENCE_CONFIG`, `INFERENCE_PORT` and an `INFERENCE_KEY` custody reference.
Do not set `program`, `name`, `scope`, `recipient` or `restore`: the component
owns these. Configure `connections.server` as `{url, secret}`, with the exact
loopback origin and a custody name authorized for that origin. The same secret
needs explicit `process` permission for injection into the server.

For a container package, `services.server` instead supplies `ports` (for example
`[{"host":8000,"container":8000}]`), `memoryMB`, `cpus`, and the same environment
entries. Use `/models` as the model directory and authorize the credential for
`container` plus the exact connection origin. The default container command
already starts the packaged server. The CPU Parakeet witness uses 8192 MiB and
two CPUs: model loading needs more memory than just the checkpoint size. Limits
are explicit; the driver never raises them after an OOM exit. This CPU Dockerfile
does not establish CUDA image compatibility. A GPU image is a separate artifact.

Container execution requires a local Linux Docker engine with working memory,
CPU and PID limits. Ports bind only to loopback. Explicit mounts are optional;
the self-contained image needs none. A host with a configured Computer sandbox
refuses this independent container driver rather than bypassing that policy.
Remote engines and multi-host scheduling are outside this driver contract.

Reopen the machine to apply the installation. The selected service is started
by existing Services; an operation checks the exact ready model and operation
before each inference. `speech_home.transcribe` becomes available for an agent's
explicit preparation grants. Selecting it gives no additional rights to old
agents. Use Settings → Agent access to authorize the installed capability, then
reopen before preparing an agent. Authorization and installation have separate
State versions; old accepted work retains its grants.
Server catalog observations describe models already available to that service;
they neither publish remote models nor grant access. A successful `/ready` or
component binding does not establish recognition quality.
Two instances use distinct service identities and settings. Removing or
disabling the instance takes effect on reopen and preserves data and historical
observations. An unconfirmed process loss never authorizes inference replay.

`tests/model-server-container.test.ts` is an optional isolated infrastructure
witness. Set `BERRY_TEST_MODEL_SERVER_IMAGE` to the built image ID and
`BERRY_TEST_MODEL_TOKENIZER_SHA256` to its tokenizer digest, then run it under the
`eval-laptop` lease. It obtains the model's actual catalog revision, installs a
package, authorizes it, reopens the machine, and invokes it from a native agent.
One second of silence verifies sample retention and finite computation only.
