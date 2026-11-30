# Repository state

State is generated operational data, not authored configuration. The package reads the
`.ci-state/` tree from an immutable commit on a consumer's generated branch, rejects
unsafe entries, and records the observed head in `<output>.head`. The snapshot action
is read-only. The consumer owns resource schemas and explicit adoption logic.

Use `preserve(source, destination)` to carry unchanged namespaces into a staged
generated tree without overwriting explicitly staged updates. Publish that tree with
the repository branches package and its expected-head guard, never with a force push.
A changed remote head requires reconciliation against a fresh snapshot. Do not store
credentials or sensitive information in public repository state.

The current loader expects an accessible HTTPS GitHub repository. Private repository
authentication is not supplied by this package.
