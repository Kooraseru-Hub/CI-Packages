# Execution report presentation

Based on Template revision 23f46897e8d3f9d0e2b7c77837c1a868ba7bed10.

Consumer configuration is intentionally small:

- `.github/config/reports/responses.toml`: optional ShieldCN theme, palette and button overrides.
- `.github/config/reports/execution.md`: optional shared report layout, with `{{stage_title}}`, `{{header_badges}}`, `{{result_block}}` and `{{children}}`.
- Operation JSON (e.g. `ci.json`, `publish.json`): title, job labels/groups, dependency relationships, failure instructions and links. Set `quality: true` to include typed code-review and rules-audit artifacts.

The original smaller Markdown fragments are built-in defaults; only override them when necessary. The renderer reads flat string tables in responses.toml, not the legacy scheduler. The only summary writer is the final reporting job; producer jobs retain logs, annotations and artifacts.

Legacy repositories can keep all GitHub records under root `config/`. Explicit report JSON paths remain supported and do not change where presentation is resolved. Both layouts at once are rejected.
