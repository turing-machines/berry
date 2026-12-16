# Build and release tooling

Use [changed-file verification](../AGENTS.md#focused-verification) for source changes. Maintainers authorize publication separately.

## CI

[CLI qualification and publication](../.gitea/workflows/cli.yml) covers Linux and Windows. [Documentation publication](../.gitea/workflows/documentation.yml) builds the site. [CI stages](ci-stage.ts) retain commands, results and original receipts. Inspect a failed attempt and its publication state before retrying.

## Packages and updates

[distribution.yaml](../distribution.yaml) selects the shipped packages. The [public package builder](public-package.ts) produces the CLI and SDK archives. [Release source](release-source.ts) identifies the input revision.

The [release transport](release-transport.ts) addresses the configured repository. The [feed](../adapters/distribution/feed.ts) verifies package metadata and the [CLI installation](../cli/installation.ts) records the selected release.
