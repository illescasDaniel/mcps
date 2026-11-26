# Releasing to npm

The package is not yet published. Release only after reviewing the exact commit, running the checks, confirming the package name is available, and confirming the license. Node.js 22 or newer is required.

1. Run `npm ci`, `npm run typecheck`, and `npm test`.
2. Inspect `npm pack --dry-run` and test the resulting package in a scratch directory. Confirm the `bin/`, `src/`, and `schemas/` files are included.
3. Confirm the intended version in `package.json` and `package-lock.json`, and check `npm view mcps version` (a 404 does not reserve the name).
4. Authenticate interactively with `npm login` using an npm account with 2FA enabled. Do not create an automation token.
5. When release is explicitly authorized, run `npm publish` interactively and complete the npm 2FA challenge. After the first publish, set the package's publishing access to **Require two-factor authentication and disallow tokens** in npm package settings.

See npm's [2FA publishing documentation](https://docs.npmjs.com/requiring-2fa-for-package-publishing-and-settings-modification/). A local interactive publish does not automatically supply a build provenance attestation.
