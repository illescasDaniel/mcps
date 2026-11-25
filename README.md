# mcps

An MCP installer that resolves repository metadata and uses `add-mcp` to update supported agent configurations. This project is under development and has not been published.

## Local use

Requires Node.js 22 or newer and the runtime required by the server (`npx`, `uvx`, or `go`). From this checkout:

```sh
npm install
node bin/mcps.js add owner/repo -a codex -a claude-code
node bin/mcps.js add owner/repo --name my-server --command uvx --arg my-server -a cursor
```

Use `--global` for user configuration, `--env KEY=VALUE` for server environment values, and `--yes` to skip review for an unambiguous configuration or a corroborated package (a single published executable whose repository URL and pinned version match). Ambiguous or uncorroborated candidates still require an explicit `--command`. Existing conflicting entries require confirmation or `--overwrite`. Configuration alone does not verify that the server starts.

Agent names accept `claude` for `claude-code` and `gemini` for `gemini-cli`. Set `GITHUB_TOKEN` or `GH_TOKEN` to raise the GitHub API rate limit used when listing Go `cmd/` directories.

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

The package path must be within the module in `go.mod`. The version may be a concrete version or `latest`. Add other necessary executable prerequisites to `requires`.

Run `npm test` for the offline tests and `npm run typecheck` to check the core use case and adapters against their TypeScript interfaces. See [the approved specification](specs/mcps/SPEC.md) for intended behavior.
