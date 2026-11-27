# Security and trust model

`mcps` treats all repository, package and registry metadata, CLI arguments, and
existing configuration as untrusted. Identifiers, paths, URLs, schema,
environment keys, and argument arrays are validated. Repository code is never
executed during resolution, and no shell is used to build launch arguments or
write configuration.

## Environment variables

Dangerous environment variables that can change runtime or network behavior are
rejected unless explicitly allowed with repeatable `--allow-env NAME`. Review
displayed metadata values before installing.

## Secrets and configuration files

- Prompted secrets are stored in plaintext in the client configuration file.
  Values entered at secret prompts are redacted in output; metadata-provided
  values are displayed.
- An existing file is restricted to mode `0600` before writing, new files are
  created owner-only, and permissions are repaired when an identical entry
  already exists. Failure to do so is reported loudly.
- Project files that are not confirmed git-ignored produce a warning.
- Symlinks are refused for project configuration paths and for the final global
  configuration file. Parent directories of global configuration are not
  checked.
- A bare URL or `--env KEY=VALUE` secret can still appear in shell history or
  process listings.
- Project configuration paths must not contain symlinks, including dangling
  links. To avoid losing comments when an adapter rewrites TOML, mcps refuses to
  change a Codex TOML file containing `#` (including `#` in a string); edit such
  files manually. JSON/JSONC files containing comments are refused for the same
  reason.
- A malformed configuration file is reported and never replaced with an empty
  one.

## Package provenance

These are checks at configuration time, not enforcement of later `npx` or
`uvx` downloads, alternative PyPI files, or dependencies.

- **npm:** `repository` metadata is publisher-supplied, so a match is
  corroboration, not proof of ownership. For pinned releases, mcps asks the
  installed npm CLI to verify the signed registry digest using an isolated
  synthetic package tree. It does not download or run the target package and
  does not independently authenticate the source repository.
- **PyPI:** project URLs are publisher-supplied. For pinned releases with an
  attestation, mcps downloads one selected distribution file with a 50 MiB limit
  and uses `pypi-attestations`, if installed, to check it against the source
  repository. The verifier is not installed automatically. Missing and
  unavailable checks are reported; a verifier rejection or malformed provenance
  envelope blocks configuration.
- Verifier tools and their trust roots must themselves be trusted and kept up to
  date.

## Network limits

Each network request has a 10-second timeout and a 2 MiB response limit, follows
at most five redirects, and inspects at most 100 candidate files or registry
entries per resolution. Registry searches are additionally bounded (10 pages,
100 entries, no repeated cursors, strict response shape).

## Temporary files

Scratch files are moved to trash when the `trash` command is available;
otherwise they remain in the system temporary directory.

## Platform support

The 0.1 release supports Linux. Windows is unsupported because executable
detection is incomplete; macOS has not been tested.
