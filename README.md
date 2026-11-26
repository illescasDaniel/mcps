# mcps

An MCP installer that resolves repository metadata and uses `add-mcp` to update supported agent configurations. This project is under development and has not been published.

![Repository metadata is resolved, reviewed, and written to agent configuration](assets/workflow.svg)

A GitHub repository is resolved to metadata, reviewed, and written to the selected agent configuration. Supported clients are Codex, Claude Code, OpenCode, Cursor, and Gemini CLI.

## Quick start

Requires Node.js 22 or newer and the runtime required by the server (`npx`, `uvx`, or `go`). From this checkout:

```sh
npm install
node bin/mcps.js add owner/repo -a codex -a claude-code
node bin/mcps.js add owner/repo --name my-server --command uvx --arg my-server -a cursor
node bin/mcps.js add owner/repo/tree/main/packages/server -a codex -y
node bin/mcps.js add owner/repo --transport http -a codex -y
node bin/mcps.js add owner/repo -g -a codex -a claude -y
node bin/mcps.js remove my-server -a codex -y
```

Removal uses the configured server name, supports the same agent aliases and project/global scopes, and preserves other entries. `uninstall` is an alias for `remove`; without `--yes`, removal asks for confirmation.

Tree URLs may be shorthand (`owner/repo/tree/<ref>/<path>`) or full GitHub URLs. Use `--global` / `-g` for user-wide configuration; existing global entries are checked for conflicts even when the agent is not auto-detected. Use `--env KEY=VALUE` for server environment values, and `--yes` to skip review for an unambiguous configuration or a corroborated package (a single published executable whose repository URL and pinned version match). `--transport stdio|http|sse` filters candidates when a server publishes both a package and a remote endpoint; without it, `--yes` prefers the pinned stdio package. Optional inputs and headers without values are skipped in non-interactive mode; required inputs and URL variables need a value or default. Top-level `environmentVariables` are inherited by package candidates. Ambiguous or uncorroborated candidates require interactive selection or an explicit `--command`. Existing conflicting entries require confirmation or `--overwrite`. Configuration alone does not verify that the server starts.

Agent names accept `claude` for `claude-code` and `gemini` for `gemini-cli`. Set `GITHUB_TOKEN` or `GH_TOKEN` to raise the GitHub API rate limit used when listing Go `cmd/` directories or monorepo workspaces. Metadata containing only unsupported package types (for example OCI-only servers) or placeholder versions (such as `$VERSION`) is rejected with a clear error rather than guessed. Remote URL variables declared in `server.json` are supported when they have a default or are supplied interactively; secret URL variables are rejected.

## Go metadata

A Go repository can provide `mcps.json` at its root. This is an mcps-specific format, not an official MCP Registry package format:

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

The package path must be within the module in `go.mod`, and that module must belong to the source GitHub repository. The version may be a concrete version or `latest`. Add other necessary executable prerequisites to `requires`.

Run `npm test` for the offline tests and `npm run typecheck` to check the core use case and adapters against their TypeScript interfaces. See [the approved specification](specs/mcps/SPEC.md) for intended behavior.

Dangerous environment variables that can change runtime or network behavior are rejected unless explicitly allowed with repeatable `--allow-env NAME`. Review displayed metadata values before installing; only values entered at secret prompts are redacted.

Automatic selection requires exact npm or PyPI versions; Go `latest` requires confirmation. Go extension modules must belong to the source GitHub repository.
Tree URL refs must be verified GitHub branches or tags. Non-default refs require interactive confirmation; object IDs and `refs/` names are rejected.
Registry entries outside the source owner's `io.github.<owner>/` namespace require interactive confirmation. An incomplete registry search blocks automatic fallback; retry interactively or use `--command`.

Remote endpoints require HTTPS, except HTTP on localhost, 127.0.0.1 or [::1]. With `--yes`, select `--transport http` or `--transport sse` for a bare URL. GitHub hostname lookalikes are rejected. URL variable values are percent-encoded.

Project configuration paths must not contain symlinks, including dangling links. To avoid losing comments when the underlying adapter rewrites TOML, mcps refuses to change a Codex TOML file containing `#` (including `#` in a string); edit such files manually. JSON/JSONC files containing comments are also refused for the same reason. The 0.1 release supports Linux. Windows is unsupported because executable detection is incomplete; macOS has not been tested.

Prompted secrets are stored in plaintext in the client configuration file. Mcps restricts an existing file to mode 0600 before writing, creates new files owner-only, repairs permissions when an identical entry already exists, and fails loudly if it cannot. Project files that are not confirmed git-ignored produce a warning. Symlinks are refused for project configuration paths and for the final global configuration file; parent directories of global configuration are not checked.

Trust model: npm `repository` and PyPI project URLs are publisher-supplied, so a match is corroboration, not proof of ownership; PyPI executable names come from the repository's `pyproject.toml`, not the published release. For pinned npm releases, mcps asks the installed npm CLI to verify the signed registry digest using an isolated synthetic package tree; it does not download or run the target package and does not independently authenticate the source repository. For pinned PyPI releases with an attestation, mcps downloads one selected distribution file with a 50 MiB limit and uses `pypi-attestations`, if installed, to check it against the source repository; it does not automatically install that verifier. Missing and unavailable checks are reported; a verifier rejection or malformed PyPI provenance envelope blocks configuration. These are checks at configuration time, not enforcement of later `npx` or `uvx` downloads, alternative PyPI files, or dependencies. Verifier tools and their trust roots must themselves be trusted and kept up to date. Scratch files are moved to trash when the `trash` command is available; otherwise they remain in the system temporary directory. A bare URL or `--env KEY=VALUE` secret can still appear in shell history or process listings.

The resolved remote URL is shown before any credential prompt and is stored exactly as shown. Registry searches are bounded (10 pages, 100 entries, no repeated cursors, strict response shape); an incomplete search blocks `--yes`.

When using `--command`, provide `--name`; the positional source is ignored. Pnpm workspace lines longer than 4096 characters are ignored.

Pinned npm packages named in server metadata require a matching published repository for automatic selection.

Verified tree references are resolved to a commit before repository files are read; the preview shows the ref and short commit ID.

## Release preparation and license

See the [npm release checklist](docs/releasing.md). Released under the [MIT License](LICENSE).
