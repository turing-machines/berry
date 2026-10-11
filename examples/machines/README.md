# Example machine recipes

These are opt-in examples and controlled/live evaluation inputs. They do not
define desktop defaults. Each example owns a `machine.yaml`; paths resolve from its directory.
Choosing a recipe does not grant provider credentials.

The shipped initial machine configurations live in [`assemblies`](../../assemblies).
Packages own their manifests under `bundles` or `components`; recipes only select
them and configure the receiving machine.
