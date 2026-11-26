# Proposed decisions for mcps

These are proposed for review before writing the specification.

1. **Success:** Resolve unambiguous npm, PyPI and Go examples into the documented launch configuration, and write selected clients through add-mcp. Preserve unrelated settings; repeating an identical install must not duplicate entries.
2. **Failures:** Stop before writes for incomplete or ambiguous metadata in non-interactive mode. Report per-agent failures and return a nonzero exit code on partial failure; report successful writes so users can retry. Existing entries with different configuration require confirmation or an explicit overwrite flag.
3. **Resources:** Network operations use finite timeouts and bounded response sizes, with clear errors and no unbounded repository scan. Exact limits will be specified as implementation targets, not service guarantees.
4. **Trust:** Repository and registry metadata are untrusted. Validate paths, URLs, schema, argument arrays and environment keys; never run repository code during resolution or interpolate commands into a shell. Preview changes before writing; redact only values entered at secret prompts. Installing config allows the selected client to run the server later.
5. **Compatibility:** Target Codex, Claude Code, OpenCode, Cursor and Gemini CLI using a pinned compatible add-mcp dependency. Project scope is default; global is explicit. Start with standard server.json, then verified registry/package candidates, and a documented versioned Go extension if needed. No promise of official Go registry support. Existing configurations remain readable by their clients; no migration or remote publishing is required.

Version selection defaults to a published concrete version when metadata supplies one; otherwise display the proposed unpinned command and require confirmation. Explicit user overrides take precedence. Prerequisite checks report missing runtimes or tools without automatically installing them.

Additional decisions confirmed during compatibility testing:

6. **Package corroboration:** A single published executable with a matching repository URL and pinned version is trusted enough for `--yes`; ambiguous packages and unpinned Go candidates still require confirmation or `--command`.
7. **Transport selection:** When metadata offers both a stdio package and remote endpoints, `--yes` prefers the stdio package and reports the choice; `--transport` selects a specific transport rather than guessing.
8. **Metadata compatibility:** Normalize older supported `server.json` schemas, skip unsupported package types when a supported entry remains, and skip optional inputs/headers in non-interactive mode while still failing on required ones.
9. **Repository forms:** Accept normalized GitHub URL variants (including `git+`, SSH and redirects) and tree URLs with ref/subpath; inspect workspace children for bare monorepo URLs, but never auto-select an ambiguous child.
10. **Executable selection:** Select a published executable automatically when only one exists or exactly one matches the package identifier; otherwise prompt or require `--command`.
11. **Global config inspection:** Inspect user-level config at the resolved path rather than relying on add-mcp's install detection, so explicitly targeted agents still get identical/conflict checks; shorthand tree URLs and a three-character minimum for registry queries avoid needless failures.
12. **Clear metadata errors:** Report unsupported-only package types (for example OCI) and placeholder versions by name instead of a generic parse failure.
13. **Shared metadata:** Inherit top-level `environmentVariables` into package candidates and skip Cargo entries like other unsupported package types. Resolve remote URL variables from declared defaults or interactive input; reject secret URL variables and revalidate the final URL.
14. **Reviewable values:** Display metadata literals, reject npm/PyPI runtime arguments, and require explicit `--allow-env NAME` for environment variables that can alter execution or network trust. Only values entered at secret prompts are redacted.
15. **Exact pins:** Only exact npm and PyPI versions qualify as pinned; Go latest requires confirmation and Go modules must belong to the source repository.
16. **Tree refs:** Verify tree refs as GitHub branches or tags; reject object IDs and refs namespaces, show ref and subpath, and require interactive confirmation for non-default refs.
17. **Registry trust:** Only the source owner's GitHub namespace is authoritative. Incomplete registry searches block automatic package fallback.
18. **Remote endpoints:** Require HTTPS except for loopback HTTP, reject GitHub hostname lookalikes, require an explicit HTTP or SSE transport for bare URLs under `--yes`, and encode URL variable values before validating the resulting URL.
19. **Project symlinks:** Refuse symlinks in project configuration paths, including dangling links, and report the failure per target.
20. **Secret storage:** Show the destination before prompting; protect files containing prompted secrets with mode 0600 and warn if project files are not git-ignored.
21. **Explicit commands and workspace parsing:** Require a name for an explicit command; parse pnpm workspaces line by line with a 4096-character line cap.
22. **Server npm association:** A pinned npm package in server metadata requires a matching version-document repository for automatic selection.
23. **Immutable ref reads:** Resolve verified branches and tags to commit IDs before reading repository files, and show the ref and short commit ID.
24. **Documentation consistency:** Describe trust tiers, ref pinning, endpoint restrictions, environment overrides, symlink refusal and secret storage together with their current behavior.

- Reject symlinks in project configuration paths, including all OpenCode candidate paths, and reject symlinked global configuration files. This conservative OpenCode check also rejects unused candidate links.
- Environment policy rejects additional home, temporary directory, certificate, package manager, and Node runtime control variables unless explicitly allowed; names must be ASCII identifiers.
25. **Review-driven hardening:** Secret-bearing configuration files are restricted before and after writing and repaired on identical entries; registry search is capped at 10 pages with strict envelope and cursor checks; the resolved remote URL is shown before credential prompts and stored as shown; npm dist-tag versions are not pinned and executable lookup uses the same `latest` release the unpinned spec launches; npm pins require strict SemVer. At that point provenance attestations were out of scope; see decision 26. Corroboration alone is not ownership proof.
26. **Provenance checks:** Check pinned npm registry attestations with the locally installed npm verifier using a synthetic package tree; this authenticates a registry digest, not a source repository or a downloaded artifact. Check one PyPI distribution against the requested repository using the separately installed `pypi-attestations` verifier; do not download the verifier automatically. Report absent or unavailable checks; reject invalid attestations. These checks do not enforce future package downloads or dependency provenance.
