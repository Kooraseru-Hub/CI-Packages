# Roblox

Build uncompressed Roblox binary models containing ModuleScripts and Folders from an explicit historical Git commit. Extracted from Registry's existing model writer. The caller chooses the root name, source file or module directory and output file. A directory root must contain an init.lua or init.luau ModuleScript.

Requires Node.js 24 and Git. From the consumer checkout:

```sh
node /path/to/ci-packages/packages/roblox/model.cjs "$(git rev-parse HEAD)" source/Module.luau build/Module.rbxm Module
```

Use `packages/roblox/model` with `commit`, `source`, `output`, and `name` in a workflow. For historical releases, fetch the corresponding Git history first. For ZIP source distributions, use native `git archive`; no wrapper package is required. For full Roblox projects or more complex instance trees use established tools such as Rojo.

Tests validate the binary chunk structure, deterministic encoding and historical Git reads. They do not launch Roblox Studio.

## Update an existing model

Use `packages/roblox/publish` with `file`, `asset-id`, `expected-name`, and optionally `receipt`. The default is an offline rehearsal. For live updates set `confirm: 'true'`, supply `ROBLOX_ASSET_API_KEY` (asset:read and asset:write), and pass `CI_DEFAULT_BRANCH` in a protected default-branch push or manual workflow. The action checks the existing asset's ID, Model type, display name and revision, PATCHes content only, records the operation immediately, polls it, and verifies the new version. It never creates an asset or retries a PATCH. Keep receipts for recovery, serialize writes per asset, and inspect uncertain operations before retrying. Moderation status is reported separately; a verified version does not guarantee moderation approval or Studio package auto-update. Native RBXM upload compatibility must be verified with a real asset. See https://create.roblox.com/docs/cloud/guides/usage-assets.

### Experience reconciliation

`experience.cjs` accepts an already-adopted `universeId` and root `placeId`, an explicit `visibility: public`, and optional desired name and description. It validates both resource identities, updates only changed metadata, and checks visibility after a single activation request, even if the response is ambiguous. It never creates a universe or place, never publishes benchmark place contents, and never uses cookie credentials. Rehearsal does not access Roblox. Public activation requires Roblox eligibility, experience maturity settings, and appropriate Open Cloud permissions.
