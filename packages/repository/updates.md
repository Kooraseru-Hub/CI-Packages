# Reviewed downstream updates

An upstream correction is propagated as a normal update PR, never as a direct write to a downstream source branch. The upstream and consumer commits are pinned; the installed revision must be known and an ancestor of the accepted upstream revision. The merge preserves consumer changes and fails on conflicting paths. Only declared managed paths are changed, and workflow locks are regenerated with the trusted upstream lock generator rather than copied from another repository.

`update-plan.cjs` provides the tested preparation and eligibility logic. The caller must authenticate with a repository-scoped App, fetch the exact revisions and create an ordinary update PR, check all required downstream jobs, and enable auto-merge only after verifying an active strict protection rule without bypasses. An unknown baseline, conflict, unavailable API, missing checks or unverified protection is a blocked update, never a successful one. Project-owned source, content and release records are excluded. This package does not perform network writes or enable auto-merge itself.

The direct lineage is Template → Roblox-Scaffold → Registry/Networker. Migrate one reviewed baseline per consumer before activating automatic propagation; do not substitute the generic Template workflow for a consumer-specific publishing graph.
