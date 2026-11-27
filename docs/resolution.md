# How mcps resolves a server

`mcps add <source>` turns a GitHub repository, a monorepo subpath, or an explicit
endpoint/command into launch configuration. This page documents the resolution
rules in detail; the [README](../README.md) covers everyday usage.

## Sources, in order

1. **`server.json` in the repository** (standard MCP server metadata). Older
   supported schemas are normalized. Unsupported package types (OCI, NuGet,
   MCPB, Cargo) are skipped when another supported entry remains. An invalid or
   unsupported explicit `server.json` is an error, not a silent fallback.
2. **The MCP registry**, matched by exact normalized repository URL — including
   `git+`, SSH and redirect variants. Registry entries outside the source
   owner's `io.github.<owner>/` namespace require interactive confirmation.
   Search is not an exhaustive repository lookup: absence is not proof that no
   listing exists.
3. **Package metadata** from npm, PyPI, or Go. A package's declared executable
   alone does not establish that it is the intended MCP server, so it is
   presented as a candidate unless corroborated (see below). Ambiguous or
   uncorroborated candidates require interactive selection or an explicit
   `--command`.
4. **Explicit input**: `--transport`, `--command` with `--arg`, `--name`,
   `--env`.

Registry searches are bounded (10 pages, 100 entries, no repeated cursors,
strict response shape). An incomplete search blocks `--yes`.

## Repository and tree URLs

- `owner/repo`, a GitHub repository URL, or a GitHub tree URL are accepted.
  Tree URLs may be shorthand (`owner/repo/tree/<ref>/<path>`) or full GitHub
  URLs.
- Refs must be verified GitHub branches or tags. They are resolved to a commit
  before repository files are read; the preview shows the ref and short commit
  ID. Non-default refs require interactive confirmation. Object IDs and
  `refs/` names are rejected.
- In a monorepo without a subpath, npm/pnpm workspace parents are inspected (at
  most 100 child directories) for `server.json` and package manifests. Pnpm
  workspace lines longer than 4096 characters are ignored.
- `GITHUB_TOKEN` or `GH_TOKEN` raises the GitHub API rate limit used when
  listing Go `cmd/` directories or monorepo workspaces. Rate limits are
  reported clearly.
- GitHub hostname lookalikes are rejected.

## Packages and runtimes

| Registry | Runtime | Notes |
| --- | --- | --- |
| npm | `npx` | Pinned versions are verified against the signed registry digest (see [security](security.md)) |
| PyPI | `uvx` | Attestations are checked when available (see [security](security.md)) |
| Go | `go run` | Requires `mcps.json` or confirmation (see below) |

- Metadata containing only unsupported package types, or placeholder versions
  such as `$VERSION`, is rejected with a clear error rather than guessed.
- Automatic selection requires exact npm or PyPI versions. Go `latest`
  requires confirmation.
- When a package identifier and its executable differ, the runtime's explicit
  package-selection syntax is used. Exactly one published executable, or one
  matching the package identifier, is selected automatically; otherwise a
  choice or an explicit command is required.
- A package candidate is **corroborated** only when exactly one executable is
  published, the published repository URL matches the source, and the version
  is pinned. `--yes` may accept only a corroborated candidate.
- Pinned npm packages named in server metadata require a matching published
  repository for automatic selection.
- PyPI executable names come from the repository's `pyproject.toml`, not the
  published release.

## Transports and endpoints

- `--transport stdio|http|sse` filters candidates when a server publishes both a
  package and a remote endpoint. Without it, `--yes` prefers the pinned stdio
  package and reports the choice.
- Remote endpoints require HTTPS, except HTTP on `localhost`, `127.0.0.1`, or
  `[::1]`. With `--yes`, a bare URL needs `--transport http` or
  `--transport sse`.
- Remote URL variables declared in `server.json` are supported when they have a
  default or are supplied interactively; secret URL variables are rejected.
  Values are percent-encoded.
- The resolved remote URL is shown before any credential prompt and is stored
  exactly as shown.

## Inputs and environment

- `--env KEY=VALUE` supplies server environment values; `--allow-env NAME`
  permits a dangerous variable (see [security](security.md)).
- Top-level `environmentVariables` are inherited by package candidates, with
  package-level entries overriding by name.
- Optional environment variables and headers without literal values are skipped
  in non-interactive mode. Required inputs and URL variables need a value or
  default, or the install fails before writing.

## Go metadata

A Go repository can provide `mcps.json` at its root. This is an mcps-specific
format, not an official MCP Registry package format:

```json
{
  "version": 1,
  "go": {
    "package": "github.com/owner/repo/cmd/server",
    "version": "v1.2.3",
    "requires": ["go", "gopls"]
  }
}
```

- The package path must be within the module in `go.mod`, and that module must
  belong to the source GitHub repository. Go extension modules must belong to
  the source repository.
- The version may be a concrete version or `latest`.
- Add other necessary executable prerequisites to `requires`.
- An unrecognized version, invalid path, missing module, or invalid requirement
  is an error. Standard server metadata takes precedence.
- Without `mcps.json`, `go.mod` plus discovered `cmd/` directories and a root
  `main.go` package produce candidates that require confirmation or an explicit
  override. A Go module name alone is insufficient.

## Conflicts, review, and `--yes`

- Before writing, mcps displays the source and evidence, server name,
  command/arguments or endpoint, environment variable names, target agents and
  scope. Metadata-provided values are displayed; only values entered at secret
  prompts are redacted.
- An identical existing entry is a no-op. A different entry with the same name
  requires per-entry approval or `--overwrite`, including with `--yes`.
- `--yes` skips review only when every choice and required input is unambiguous,
  or when a package candidate is corroborated. It cannot supply missing values.
- `--command` overrides resolved launch details and requires `--name`; the
  positional source is then ignored.
- Existing global entries are checked for conflicts even when the agent is not
  auto-detected.
- Configuration alone does not verify that the server starts or completes an MCP
  handshake.

## Removal

`mcps remove <name>` (alias: `uninstall`) uses the configured server name,
supports the same agent aliases and project/global scopes, and preserves other
entries. Without `--yes`, removal asks for confirmation.
