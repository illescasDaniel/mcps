# MCP installer CLI: interface sketch

## Goal

Resolve a repository or explicit server configuration into an MCP client configuration, then use `add-mcp` to write it for selected agents.

## Proposed interface

```text
npx mcps add illescasDaniel/codenav-mcp -a codex -a claude-code
npx mcps add illescasDaniel/codenav-go-mcp -a opencode -g
npx mcps add owner/repo --name navigation --env KEY=value
npx mcps add owner/repo --command /path/to/server --arg value
npx mcps add https://github.com/owner/repo/tree/main/packages/server -a codex -y
npx mcps add owner/repo --transport http -a codex -y
```

Without `-a`, select detected agents interactively; explicit repeated `-a` selects targets. Support Codex, Claude Code, OpenCode, Cursor and Gemini CLI, with `claude` and `gemini` as aliases. `-g` selects global scope; `--transport` filters stdio/http/sse candidates. ZCode is a possible later adapter; GLM running through an already supported client uses that client.

## Resolution

1. Read and validate explicit MCP `server.json` metadata in the repository, or match an MCP registry record to the exact repository URL. Older supported schemas are normalized; unsupported package types are skipped when another supported entry remains.
2. If insufficient, inspect npm, Python or Go package metadata and confirm the published package where applicable. A GitHub tree URL selects a ref/subpath; bare monorepo URLs inspect npm/pnpm workspace children. Discovery proposes candidates rather than assuming any executable is an MCP server.
3. Present multiple candidates for selection. If necessary information remains missing, ask for it or accept explicit command and arguments. Non-interactive mode fails rather than guessing, except for corroborated packages and an unambiguous stdio default when both a package and remote endpoints are published.

Go module metadata does not identify the intended server command. Define a versioned, namespaced metadata extension for Go launch details after checking the standard's extension rules. Do not claim the official registry supports Go modules. A Go command can use `go run <module>/<command>@<version>` when explicitly identified; prerequisite tools such as `gopls` must be reported.

## Review and results

Show the source, selected package or endpoint, command and arguments, environment variable names, scope, and target agents before writing. Avoid printing secret values. `-y` skips confirmation only for complete, unambiguous results; it cannot supply missing values. Report success or failure per agent and exit unsuccessfully on partial failure. Configuring a server does not establish that it starts or completes an MCP handshake.

Preserve existing client configuration through the `add-mcp` API. Validate remote metadata and avoid executing repository code during discovery. Handle unsupported formats or client capabilities explicitly; do not silently drop required configuration.

## Open design choices

- Exact Go extension schema and how it can coexist with registry-valid `server.json`.
- Version policy for resolved packages and Go modules, and whether users can request a pinned version.
- Conflict behavior when a server name already exists in a selected client.
- Handling client-specific config limitations and prerequisite checks.

This is an interface sketch for review, not an implementation specification.
