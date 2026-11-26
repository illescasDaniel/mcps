import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkNpmProvenance, checkPyPIProvenance } from '../src/provenance.js';

const name = 'example';
const version = '1.0.0';
const repo = 'https://github.com/acme/example';
const npmResult = entry => ({ stdout: JSON.stringify({ invalid: [], missing: [], verified: [entry] }), stderr: '' });
const verifiedEntry = { name, version, location: 'node_modules/example', attestations: { provenance: {} }, attestationBundles: [{ predicateType: 'https://slsa.dev/provenance/v1', bundle: { dsseEnvelope: {} } }] };

test('given an npm verifier result, when provenance was verified, then only the signed digest is reported', async () => {
	const result = await checkNpmProvenance(name, version, async () => npmResult(verifiedEntry));
	assert.equal(result.status, 'verified');
	assert.match(result.detail, /source repository was not independently verified/);
});

test('given npm without provenance, when checking, then missing and invalid evidence are distinguished', async () => {
	const missing = await checkNpmProvenance(name, version, async () => npmResult({ name, version, location: 'node_modules/example' }));
	assert.equal(missing.status, 'missing');
	const invalid = await checkNpmProvenance(name, version, async () => { throw Object.assign(new Error(), { stderr: 'EATTESTATIONVERIFY' }); });
	assert.equal(invalid.status, 'invalid');
	const unavailable = await checkNpmProvenance(name, version, async () => { throw new Error('network down'); });
	assert.equal(unavailable.status, 'unavailable');
});

const file = { filename: 'example-1.0.0-py3-none-any.whl', url: 'https://files.pythonhosted.org/packages/aa/bb/example-1.0.0-py3-none-any.whl', size: 123 };
const metadata = provenance => async url => url.includes('/integrity/') ? provenance : { urls: [file] };
test('given a PyPI attestation, when checking, then the verifier receives the artifact and expected repository', async () => {
	let args;
	const result = await checkPyPIProvenance(name, version, repo, metadata({ attestation_bundles: [{}] }), async (command, passed) => { args = [command, ...passed]; return { stdout: '', stderr: '' }; }, async () => {});
	assert.equal(result.status, 'verified');
	assert.deepEqual(args.slice(0, -1), ['pypi-attestations', 'verify', 'pypi', '--repository', repo]);
	assert.ok(args.at(-1).endsWith('/' + file.filename));
});

test('given PyPI provenance states, when checking, then absent, malformed, failed and unavailable are distinguished', async () => {
	assert.equal((await checkPyPIProvenance(name, version, repo, metadata(null))).status, 'missing');
	assert.equal((await checkPyPIProvenance(name, version, repo, metadata({}))).status, 'invalid');
	const present = metadata({ attestation_bundles: [{}] });
	assert.equal((await checkPyPIProvenance(name, version, repo, present, async () => { throw Object.assign(new Error(), { stderr: 'Verification failed for example' }); }, async () => {})).status, 'invalid');
	assert.equal((await checkPyPIProvenance(name, version, repo, present, async () => { throw new Error('ENOENT'); }, async () => {})).status, 'unavailable');
});

test('given an oversized PyPI artifact, when checking provenance, then no download is attempted', async () => {
	let downloaded = false;
	const get = async url => url.includes('/integrity/') ? { attestation_bundles: [{}] } : { urls: [{ ...file, size: 51 * 1024 * 1024 }] };
	const result = await checkPyPIProvenance(name, version, repo, get, async () => ({}), async () => { downloaded = true; });
	assert.equal(result.status, 'unavailable'); assert.equal(downloaded, false);
});
