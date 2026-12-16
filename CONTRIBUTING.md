# Contributing to Berry

## Check out the sources

For the coding agent alone, follow [Run from source](README.md#run-from-source). Development, UI builds and documentation also use Berry UI. Clone Berry with `--recurse-submodules` or run the following at the Berry root to check out the pinned UI revision.

```sh
git submodule update --init --checkout berry-ui
git submodule status berry-ui
```

If a fork has no sibling `berry-ui` repository, set the submodule URL in the clone's local Git configuration to a reachable Berry UI remote before updating. See [.gitmodules](.gitmodules).

## Install the toolchain

Install Git and mise. Install the [native build prerequisites](README.md#run-from-source) for your platform. The [toolchain file](mise.toml) pins the Node.js version and the Python and uv tools used by the build. Review the file before trusting the checkout.

```sh
mise trust
mise install --locked
mise exec -- npm run dependencies:install -- berry-ui/shared berry-ui/renderers
mise exec -- npm run dependencies:check -- berry-ui/shared berry-ui/renderers
```

The install command includes the runtime and prepares native dependencies. The examples below assume the pinned tools are on `PATH` through mise. Without shell integration, prefix a command with `mise exec --`.

## Run the source CLI

Use a fresh profile to keep test data, runtime selection and provider settings separate from an installed Berry. In a POSIX shell at the root, run

```sh
export BERRY_CONFIG_DIR="$(mktemp -d)"
npm run cli
```

In PowerShell, use

```powershell
$env:BERRY_CONFIG_DIR = Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString())
npm run cli
```

Shell opens **Providers** on a fresh profile. [Connect a model](README.md#connect-your-model) or press Esc twice to explore files and terminals without sending a model request. Type `/quit` to exit. To stop the local test host, run `npm run cli -- runtime stop` in the same terminal.

For commands outside the checkout, [define `berry` in your shell](docs/quickstart.md#use-berry-in-your-own-project).

To explore the [Berry UI components](berry-ui/), run `npm run ui:showcase` at the Berry root and open the URL it prints. The [documentation guide](docs/README.md) covers the site build and preview.

## Verify the change

Read the [project instructions](AGENTS.md), [runtime boundaries](runtime/README.md) and [test guidance](tests/AGENTS.md). Use a topic branch from `main`. For code changes, inspect the plan and run the affected checks from the repository root.

```sh
npm run check -- --plan --changed
npm run check -- --changed
```

Full suites run in CI. For prose changes, review the diff and verify affected links. Check changes to runnable Markdown with its reader. Include the commands and results in your pull request, and note any unavailable providers or platforms.
