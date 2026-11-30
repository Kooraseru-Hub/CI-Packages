# Execution report presentation

Restored from Template revision 23f46897e8d3f9d0e2b7c77837c1a868ba7bed10. Copy this directory to `config/reports/` in a consumer to customize the Markdown templates, ShieldCN palette, header and navigation buttons. Keep each operation's job metadata and repair guidance in a JSON file in that directory. The renderer consumes only the palette, header, badges and button tables in responses.toml; the legacy scheduler and its response tree are not used. Only the final reporting job writes the Actions summary.
