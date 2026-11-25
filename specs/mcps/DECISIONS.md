# Proposed decisions for mcps

These are proposed for review before writing the specification.

1. **Success:** Resolve unambiguous npm, PyPI and Go examples into the documented launch configuration, and write selected clients through add-mcp. Preserve unrelated settings; repeating an identical install must not duplicate entries.
2. **Failures:** Stop before writes for incomplete or ambiguous metadata in non-interactive mode. Report per-agent failures and return a nonzero exit code on partial failure; report successful writes so users can retry. Existing entries with different configuration require confirmation or an explicit overwrite flag.
3. **Resources:** Network operations use finite timeouts and bounded response sizes, with clear errors and no unbounded repository scan. Exact limits will be specified as implementation targets, not service guarantees.
4. **Trust:** Repository and registry metadata are untrusted. Validate paths, URLs, schema, argument arrays and environment keys; never run repository code during resolution or interpolate commands into a shell. Preview changes before writing; do not show secret values. Installing config allows the selected client to run the server later.
5. **Compatibility:** Target Codex, Claude Code, OpenCode, Cursor and Gemini CLI using a pinned compatible add-mcp dependency. Project scope is default; global is explicit. Start with standard server.json, then verified registry/package candidates, and a documented versioned Go extension if needed. No promise of official Go registry support. Existing configurations remain readable by their clients; no migration or remote publishing is required.

Version selection defaults to a published concrete version when metadata supplies one; otherwise display the proposed unpinned command and require confirmation. Explicit user overrides take precedence. Prerequisite checks report missing runtimes or tools without automatically installing them.
