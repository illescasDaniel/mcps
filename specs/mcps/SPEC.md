# MCP installer CLI

## Metadata

- **Feature:** Resolve MCP server installation metadata and configure selected coding agents using add-mcp.
- **Design:** [Interface sketch](../../design/mcps/DESIGN.md), approved 2026-11-25 in chat.
- **Design decisions:** [Proposals](DECISIONS.md), confirmed 2026-11-25 in chat.
- **Spec approved:** 2026-11-25 in chat.

## Design decisions

### Success criteria

Resolve supported unambiguous npm, PyPI, and Go examples into the documented launch configuration; configure each selected client without changing unrelated entries. Repeating an identical install creates no duplicates or confirmation prompts for conflicts. Config writes do not establish server readiness.

### Failure handling

Fail before writes if resolution or required inputs are incomplete, ambiguous in non-interactive mode, unsafe, or unsupported. A conflicting existing entry requires interactive confirmation or `--overwrite`. Report each agent's outcome; exit nonzero for any failure and retain successful writes for a safe retry. Never silently omit required fields. Cancellation before writes leaves config unchanged.

### Performance & resource budget

Each network request has a 10-second timeout and a 2 MiB response limit; follow at most five redirects and inspect at most 100 candidate files or registry entries per resolution. Report limits or unavailable services clearly. Repository files are read from `raw.githubusercontent.com`; the Go `cmd/` listing uses one GitHub API call, and `GITHUB_TOKEN` or `GH_TOKEN` may be used to raise its rate limit. No latency guarantee is made for third-party services.

### Trust boundary

All repository, package and registry metadata, CLI arguments, and existing config are untrusted. Validate identifiers, paths, supported URLs, schema, environment keys and argument arrays. Never execute repository code or use a shell for resolution or launch argument construction. Display metadata values in output; redact only values entered at secret prompts. Local configuration writes occur only after review or an eligible `--yes`. Installing config allows the chosen client to launch the server later.

### Compatibility & rollout

Use a pinned compatible add-mcp dependency, with adapters for `codex`, `claude-code`, `opencode`, `cursor`, and `gemini-cli`; accept `claude` and `gemini` as aliases for the latter two. Project scope is default; `--global` selects user scope. Preserve unrelated client data; do not migrate existing configurations. No automatic runtime installation or publication. No direct ZCode adapter in this version.

## Triggers & routing

`mcps add <source>` accepts GitHub `owner/repo`, a GitHub repository URL, a shorthand or full GitHub tree URL identifying a ref and monorepo subpath, or an explicit remote HTTP(S) endpoint. An explicit command can be supplied with `--command` and repeated `--arg`. `-a` / `--agent` is repeatable, `-g` / `--global` chooses user scope, `-n` / `--name` overrides the server name, `--transport stdio|http|sse` filters candidates, and `--env KEY=VALUE` is repeatable. `-y` / `--yes` skips review only when all choices and required inputs are unambiguous, or when a package candidate is corroborated; `--overwrite` permits replacement of conflicting entries. An explicit command overrides resolved launch details. Empty values remain valid only where metadata permits them. `--help` documents options and exit codes. Agent aliases `claude` and `gemini` normalize to `claude-code` and `gemini-cli`; other names must be supported exactly.

When no agent is supplied, interactive mode presents detected supported agents for selection; if none are detected, it presents all supported agents. With `--yes`, no explicit agent and no detected agents is an error; otherwise target detected agents. Explicit agents are honored even if not detected. Invalid agent names fail before writes.

On success exit 0; on invalid input, cancellation, discovery or write failure exit nonzero. Output identifies each target and resulting status, including partial success. Global configuration is inspected from the resolved user-level config path directly; an explicitly targeted agent is checked for identical or conflicting entries even when add-mcp does not detect it as installed.

## Interfaces & contracts

Resolve repository metadata in order: root `server.json`; exact repository matches in configured MCP registry; package metadata from the root and conventional `cmd/` candidates for Go; explicit user input. An invalid or unsupported explicit `server.json` produces a clear error, not a silent fallback, except that older supported schemas are normalized and unsupported package types (OCI, NuGet, MCPB, Cargo) are skipped when another supported entry remains. Top-level `environmentVariables` are inherited by package candidates, with package-level entries overriding by name. Multiple viable entries at a tier require a selection or explicit command. Registry search is not an exhaustive repository lookup; absence is not proof of no listing. Only exact normalized repository URLs match, including `git+`, SSH and redirect variants; follow pagination within the resource budget and report truncated search. Read repository files from `raw.githubusercontent.com`, honoring a tree URL's ref and subpath; use the GitHub API to verify refs and list Go `cmd/` directories and monorepo workspace parents, sending `GITHUB_TOKEN` or `GH_TOKEN` when available and reporting rate limits clearly. In a monorepo without a subpath, inspect npm/pnpm workspace parents (at most 100 child directories) for `server.json` and package manifests. Registry queries use a term of at least three characters, falling back to `owner/repo` for short repository names. Placeholder package versions are rejected explicitly.

Translate supported standard metadata into structured stdio command, argument and environment arrays, or an HTTP(S) endpoint with headers. Support npm via `npx`, PyPI via `uvx`, and Go modules via `go run`. If a package identifier and its executable differ, use the runtime's explicit package-selection syntax; do not assume they match. When metadata or a published package yields exactly one executable, or exactly one executable matches the package identifier, select it automatically; otherwise require a selection or an explicit command. Do not invent required options, runtime flags, credentials or remote URLs. A package's declared executable alone does not establish it is the intended MCP server: present it as a candidate for interactive confirmation, or require an explicit command in non-interactive mode. A package candidate is corroborated only when exactly one executable is published, the published repository URL matches the source, and the version is pinned; `--yes` may accept only a corroborated candidate. When one stdio candidate and at least one remote candidate are otherwise unambiguous, `--yes` selects the stdio candidate and reports the choice; `--transport` selects a specific transport. Verify published npm/PyPI metadata and repository association when relying on package metadata; missing or conflicting evidence cannot yield an automatic choice.

Go metadata: root `mcps.json` is an optional versioned extension used only for Go discovery, not an official MCP Registry format. Version 1 has exactly the shape `{"version":1,"go":{"package":"github.com/owner/repo/cmd/server","version":"v1.2.3","requires":["go","gopls"]}}`. `package` must be within the declared module path; `version` is a concrete Go module version or `latest`; `requires` is an array of executable names. An unrecognized version, invalid path, missing module, or invalid requirement is an error. Standard server metadata takes precedence. In the absence of `mcps.json`, `go.mod` plus discovered `cmd/` directories and a root `main.go` package produces candidates requiring confirmation or explicit override; Go module name alone is insufficient.

Prefer a concrete published version when supplied by metadata; otherwise display the unpinned choice and require interactive confirmation. `--yes` cannot accept an unpinned or uncorroborated inferred candidate; an explicit command or a corroborated pinned package candidate is an intentional choice; Go `latest` requires interactive confirmation. Optional environment variables and headers without literal values are skipped in non-interactive mode; required inputs still fail before writes. Remote URL variables declared in metadata are resolved from defaults or interactive input, with secret URL variables rejected and final URLs revalidated before writes. Check required executables are available and report missing prerequisites without installing them. Missing launch runtime blocks writes; missing separately declared prerequisites are clearly reported before confirmation.

Before writing, display source and evidence, server name, command/arguments or endpoint, environment variable names, target agents and scope; display metadata-provided environment values, headers, and full remote URLs; redact only values entered at secret prompts. An identical existing entry is a no-op. Different existing entries require per-entry approval or `--overwrite`, including with `--yes`. Use add-mcp's structured API rather than constructing shell commands. Unsupported required client fields fail that target visibly. Preserve unrelated configuration and report inability to safely read or update it; never replace a malformed config with an empty one.

## Data & migration

Client configuration files are the only persistent output. Project and global destinations follow add-mcp's agent adapters. No lockfile or migration is introduced. A failed multi-agent operation can leave successful changes in place; report them and allow idempotent retry. Manual removal through the client or add-mcp is the rollback.

## Acceptance criteria

### Scenario: Explicit standard package metadata

**Given** a repository contains valid unambiguous npm or PyPI `server.json` metadata **When** the user chooses agents and confirms **Then** the CLI writes the specified package, transport, arguments and environment configuration to each selected agent.

### Scenario: Go extension

**Given** a Go module and valid `mcps.json` name a command within that module **When** installation is confirmed **Then** the selected clients receive the structured `go run` command and prerequisites are reported.

### Scenario: Explicit endpoint or command

**Given** a user supplies an HTTP(S) endpoint or an explicit command with arguments and environment values **When** installation is confirmed **Then** those exact structured values and the chosen custom name are used without shell interpolation.

### Scenario: Candidate and missing information

**Given** discovery finds multiple candidates or lacks required information **When** the user runs interactively **Then** the CLI requests a choice or missing input; **when** run non-interactively it exits without writes.

### Scenario: No authoritative metadata

**Given** only an uncorroborated package executable or Go command directory is discovered **When** the user runs with `--yes` and no explicit command **Then** the CLI refuses to infer it is the intended server and writes nothing.

### Scenario: Corroborated package metadata

**Given** a package publishes exactly one executable, its repository URL matches the source, and its version is pinned **When** the user runs with `--yes` **Then** the CLI selects that executable, reports the corroborated metadata, and writes the configuration without prompting.

### Scenario: Transport selection

**Given** server metadata publishes both a stdio package and remote endpoints **When** the user runs with `--yes` **Then** the CLI selects the pinned stdio package and reports the choice; **given** `--transport http` or `--transport sse` **then** that transport is used, and an unavailable transport fails before writing.

### Scenario: Monorepo subpath

**Given** a GitHub tree URL identifies a ref and subpath in a monorepo **When** resolution reads files **Then** it uses the verified ref’s commit SHA and subpath on `raw.githubusercontent.com`; **given** a bare monorepo repository URL **then** npm/pnpm workspace children are inspected and ambiguous results require a choice or explicit command.

### Scenario: Legacy metadata and optional inputs

**Given** an older supported `server.json` schema with snake_case fields or an entry with unsupported package types **When** metadata is parsed **Then** the supported entries are normalized and used; **given** optional inputs or headers without values **when** running non-interactively **then** they are skipped while required inputs still fail.

### Scenario: Registry search limitations

**Given** registry search has no exact match, is unavailable, or exceeds the search limit **When** resolution continues or stops **Then** the CLI reports the condition and never presents an unrelated entry as an exact match.

### Scenario: Repeated install and conflicts

**Given** an identical entry exists **When** it is installed again **Then** the entry remains unchanged; **given** a different entry with the same name **when** no confirmation or `--overwrite` is provided **then** that entry is not changed.

### Scenario: Partial write failure

**Given** several agents are selected and one write fails **When** the operation completes **Then** each success and failure is reported, the exit is nonzero, and a retry does not duplicate successful entries.

### Scenario: Invalid metadata and unsafe inputs

**Given** malformed metadata, an escaping Go package path, invalid environment key, unsupported required field, or invalid agent **When** it is validated **Then** the CLI reports the error without executing the metadata or overwriting existing configuration.

### Scenario: Secrets and config preservation

**Given** secret environment values or headers and unrelated existing settings **When** the user previews or encounters an error **Then** values entered at secret prompts are redacted and unrelated settings remain unchanged.

### Scenario: Version and prerequisites

**Given** a concrete version or explicit Go `latest` and required runtimes **When** installation proceeds **Then** that version is retained; **given** an unpinned inferred candidate or missing launch runtime **when** running non-interactively **then** it fails before writing.

### Scenario: Network and malformed config failures

**Given** a request exceeds its timeout or size limit, or an existing config cannot safely be parsed **When** it is needed **Then** the CLI reports the failure and never replaces that config with an empty file.

## Out of scope

- Direct ZCode configuration, publishing packages or registry entries, and installing dependencies or runtimes.
- Running or verifying an MCP handshake, and guaranteeing the safety or functionality of third-party servers.
- Automatic guessing from prose, arbitrary recursive repository execution, or guaranteed discovery of every registry entry.

Security review: show metadata-provided values in the preview, including environment values; only values entered at secret prompts are redacted. npm and PyPI `runtimeArguments` are rejected. Dangerous runtime, loader, proxy, certificate, Git and package-manager environment variables require explicit `--allow-env NAME` (repeatable).

Exact npm semver and PyPI release versions alone qualify as pinned. Go `latest` requires confirmation, and Go extension modules must belong to the source GitHub repository.
Tree URL refs must be verified through the GitHub API as branches or tags. Object IDs and `refs/` names are rejected; non-default refs require interactive confirmation and ref and subpath appear in evidence.
Registry entries are authoritative only in the source owner's `io.github.<owner>/` namespace, matched case-insensitively; evidence includes the full registry name. Registry errors and truncation block package fallback under `--yes`.
Bare URL endpoints require `--transport http` or `--transport sse` under `--yes`. Endpoints must use HTTPS except for HTTP on localhost, 127.0.0.1 or [::1]. GitHub hostname lookalikes are rejected. Remote URL variable values are percent-encoded and the resulting URL is validated again.
Project configuration paths and their parent components below the working directory must not be symlinks, including dangling links. Failures are reported per agent.
Prompted secrets are preceded by a destination preview. Files that receive prompted secrets are restricted to 0600 before the write, created owner-only (umask 077), and repaired when an identical entry already exists; failure to restrict permissions is an error. Project files that cannot be confirmed git-ignored produce a warning. Symlink checks cover project configuration paths (including every OpenCode candidate) and the final global configuration file, not global parent directories. Remote URLs are canonicalised once, shown before credential prompts, and written as shown. Registry searches are bounded and strictly validated. PyPI corroboration relies on `pyproject.toml` script names and publisher-supplied project URLs; npm corroboration relies on the publisher-supplied `repository` field; neither is proof of ownership.
An explicit command requires `--name` because the positional source is ignored. Pnpm workspace lines longer than 4096 characters are ignored.
Pinned npm packages named by server metadata are interactive-only if the published version document lacks a matching repository.
Verified tree refs resolve to a commit SHA before raw file reads; evidence includes the human ref and short SHA.
