# mcps

Install an MCP server in your coding agents from a GitHub repository, without
hand-editing configuration files.

`mcps` resolves a repository to launch metadata, shows you what it found, and
writes the result through [`add-mcp`](https://www.npmjs.com/package/add-mcp).
It supports **Codex**, **Claude Code**, **OpenCode**, **Cursor**, and **Gemini
CLI**.

![Repository metadata is resolved, reviewed, and written to agent configuration](https://raw.githubusercontent.com/illescasDaniel/mcps/main/assets/workflow.svg)

## Example: install CodeNav

[CodeNav](https://github.com/illescasDaniel/codenav-mcp) is a Python
code-navigation MCP server. Choose agents interactively and install into the current project:

```sh
npx @danielxir96/mcps add illescasDaniel/codenav-mcp
```

`mcps` reads the repository's `server.json`, finds the pinned PyPI release, and
proposes:

```text
uvx --from codenav-mcp==1.0.4 codenav-mcp
```

The installer asks for required settings and offers optional settings under advanced configuration. It shows the package version and provenance status before confirmation. Unavailable provenance does not block installation; invalid provenance does. For likely duplicate launches under another name, choose whether to reuse the existing registration, replace it, or keep both.

After you confirm, the equivalent configuration is written for each agent (the
Codex form looks like this):

```toml
[mcp_servers.codenav-mcp]
command = "uvx"
args = [ "--from", "codenav-mcp==1.0.4", "codenav-mcp" ]
env = { }
```

Useful variations:

```sh
# Global (user-wide) configuration instead of project scope
npx @danielxir96/mcps add illescasDaniel/codenav-mcp -a codex -g

# Pass a server environment variable
npx @danielxir96/mcps add illescasDaniel/codenav-mcp -a codex --env CODENAV_MCP_READ_ONLY=1

# Skip review; valid here because the package is pinned and corroborated
npx @danielxir96/mcps add illescasDaniel/codenav-mcp -a codex -y

# Later, remove it
npx @danielxir96/mcps remove codenav-mcp -a codex
```

From this checkout, replace `npx @danielxir96/mcps` with `node bin/mcps.js`.

## Install

Requires Node.js 22 or newer and the runtime the server needs (`npx`, `uvx`, or
`go`).

```sh
npx @danielxir96/mcps add owner/repo -a codex -a claude-code
```

Or, from a checkout:

```sh
npm install
node bin/mcps.js add owner/repo -a codex -a claude-code
```

## Quick start

```sh
# Install for explicit agents (repeat -a)
npx @danielxir96/mcps add owner/repo -a codex -a claude-code

# Custom name and a PyPI executable
npx @danielxir96/mcps add owner/repo --name my-server --command uvx --arg my-server -a cursor

# A package inside a monorepo
npx @danielxir96/mcps add owner/repo/tree/main/packages/server -a codex -y

# A remote HTTP endpoint
npx @danielxir96/mcps add owner/repo --transport http -a codex -y

# User-wide configuration, no review
npx @danielxir96/mcps add owner/repo -g -a codex -a claude -y

# Remove (alias: uninstall); asks for confirmation without --yes
npx @danielxir96/mcps remove my-server -a codex -y
```

Without `-a`, mcps lets you pick from the agents it detects (or from all
supported agents if none are found). `--yes` skips review only when the result
is unambiguous or the package is corroborated; it never invents missing values.

## Commands and options

```text
Usage: mcps add <owner/repo|URL> [options]
       mcps remove <name> [--agent <agent> ...] [--global] [--yes]
```

| Option | Description |
| --- | --- |
| `-a, --agent <agent>` | Target agent: `codex`, `claude-code` (`claude`), `opencode`, `cursor`, `gemini-cli` (`gemini`); repeatable |
| `-g, --global` | Use user-wide configuration instead of project configuration |
| `-n, --name <name>` | Override the server name |
| `--transport <t>` | Filter candidates: `stdio`, `http`, or `sse` |
| `--command <path>` | Explicit server executable (requires `--name`) |
| `--arg <value>` | Command argument; repeatable |
| `--env <KEY=VALUE>` | Server environment variable; repeatable |
| `--allow-env <NAME>` | Allow a dangerous environment variable; repeatable |
| `-y, --yes` | Skip review when unambiguous or corroborated |
| `--overwrite` | Replace a conflicting existing entry |
| `-h, --help` | Show help |

Exit status is `0` on success and nonzero on failure or cancellation. A failed
multi-agent install reports each agent's outcome and leaves successful writes in
place, so a retry is safe.

## How it works

1. Read standard `server.json` metadata, or match an exact repository URL in the
   MCP registry.
2. If needed, inspect npm, PyPI, or Go package metadata. Multiple candidates
   require a choice or an explicit command.
3. Select agents early, then collect required inputs and optionally configure advanced settings.
4. Show the source, pinned package version, command or endpoint, agents, and scope.
5. Review likely duplicate launches and write configuration through `add-mcp`, preserving unrelated entries. The summary lists paths and the activation step.

Details — including tree URLs, monorepos, Go `mcps.json`, transport selection,
and conflict rules — are in [How mcps resolves a server](docs/resolution.md).

## Documentation

| Document | Contents |
| --- | --- |
| [Resolution rules](docs/resolution.md) | Metadata sources, tree URLs, monorepos, Go metadata, transports, conflicts |
| [Security and trust model](docs/security.md) | Secrets, file permissions, provenance checks, network limits, platform support |
| [Releasing to npm](docs/releasing.md) | Release checklist and 2FA publishing |
| [Specification](specs/mcps/SPEC.md) | Approved behavior and acceptance criteria |

## Development

```sh
npm test          # offline tests
npm run typecheck # check core and adapters against their interfaces
```

Released under the [MIT License](LICENSE).
