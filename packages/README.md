# Packages and reusable content

Berry packages are plain directories with a minimal flat `berry.json` (`name` and a `main` target or named `entries`), distributed as deterministic `sha256`-verified canonical archives.

The [project role boundary](../runtime/README.md#runtime-host-adapters-and-packages)
owns the distinction between distribution, implementation and activation. Concrete
provider, protocol, process and OS implementations live in [adapters/](../adapters/);
their selected configuration and activation live in
[host configuration](../host/host-configuration.ts).

See the [package contract](../docs/content/packages.md) for package authoring,
dependencies and runtime deployment. The
[manifest reader](../host/package-manifest.ts) and
[package store](../host/package-store.ts) own manifest validation and canonical
archive packing/verification.
