# Machine container artifact

Build from the repository root:

```sh
docker build --file deploy/machine/Dockerfile --iidfile /path/to/image.id .
```

The Dockerfile pins official Node 24.21.0 base images and uses the locked public
dependencies. It compiles the native Linux PTY with two build jobs and builds the
existing UI resource catalog. Its explicit context allowlist excludes private
Cloud implementation, credentials, machine data, repository metadata and host
dependencies. Only `cloud/client` enters the image. The resulting content digest,
not a mutable tag or source commit alone, identifies the deployed artifact.
Keep the OCI index/manifest and image configuration digests distinct when moving
between Docker image stores.

The process is the ordinary `node composition/serve.ts`; there is no hosted
machine implementation or second execution lifecycle. The default declaration
is the finite, model-free `assemblies/machine.yaml`. An operator can supply another
already reviewed declaration through the existing positional arguments.

The host provisions one bounded persistent filesystem at `/data`, owned by
UID/GID 1000, with `state`, `workspace` and `home` directories. SQLite History and
State use `/data/state/machine.sqlite`; workspace files use `/data/workspace`.
Existing secret custody follows the machine profile. Never mount the Cloud
database, Docker socket, provider keys or another machine's directory.

Supply the separate machine administrator bearer as `BERRY_SERVER_TOKEN`; it
is not an account session or provider credential. The ordinary server listens
only on container loopback port 8080 and retains its Host/authentication checks.
Publishing a Docker port alone does not establish a hosted client route. Cloud
must qualify its authenticated transport before exposing tenant access.

Runtime selection, hard CPU/memory/swap/PID limits, scratch bounds, rotated logs,
network admission and persistent-volume ownership belong to the host. The image
declares no anonymous volumes or automatic restarts. SIGTERM invokes the ordinary
machine shutdown; the outer owner must independently confirm complete container
termination and storage release. A lost heartbeat never proves either fact.

`evals/scenarios/hosted-runtime.ts` exercises a preloaded exact image on a verified
Linux host with runsc and cgroup v2. See `evals/README.md` for the finite isolated
trial. The artifact alone does not provide Fleet supervision, network/edge
authorization, a hosted user journey, off-host recovery or measured capacity.
Optional browser, Python/audio and external-provider facilities require their
own host capability and acceptance profiles.
