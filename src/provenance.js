import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fetchJson } from './discovery.js';

const exec = promisify(execFile);
const safeNpmName = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const safePyName = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const safeVersion = /^[A-Za-z0-9][A-Za-z0-9.+_-]*$/;
const slsa = new Set(['https://slsa.dev/provenance/v1', 'https://slsa.dev/provenance/v0.2']);

/**
 * Check a signed npm registry record with npm's verifier, without executing or
 * unpacking the target package. This verifies the attested registry digest,
 * not the source repository or any later download.
 */
export async function checkNpmProvenance(name, version, run = exec) {
	if (!safeNpmName.test(name) || !safeVersion.test(version)) return { status: 'invalid', detail: 'invalid package identity' };
	const dir = await mkdtemp(join(tmpdir(), 'mcps-provenance-'));
	try {
		const moduleDir = join(dir, 'node_modules', ...name.split('/'));
		await mkdir(moduleDir, { recursive: true });
		await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'mcps-provenance-check', version: '1.0.0', dependencies: { [name]: version } }));
		await writeFile(join(moduleDir, 'package.json'), JSON.stringify({ name, version }));
		const env = { PATH: process.env.PATH || '', HOME: dir, USERPROFILE: dir, npm_config_cache: join(dir, 'cache'), npm_config_registry: 'https://registry.npmjs.org/', npm_config_userconfig: join(dir, 'npmrc'), npm_config_globalconfig: join(dir, 'global-npmrc'), npm_config_ignore_scripts: 'true' };
		let stdout;
		try { ({ stdout } = await run('npm', ['audit', 'signatures', '--no-package-lock', '--json', '--include-attestations'], { cwd: dir, env, timeout: 60000, maxBuffer: 8 * 1024 * 1024 })); }
		catch (error) {
			const failure = /** @type {any} */ (error);
			const text = String(failure.stdout || '') + String(failure.stderr || '');
			if (/EATTESTATION(?:VERIFY|SUBJECT)|EINTEGRITY(?:SIGNATURE)?|EEXPIREDSIGNATUREKEY/.test(text)) return { status: 'invalid', detail: 'npm rejected the signature or attestation' };
			return { status: 'unavailable', detail: 'npm verifier failed or is unavailable' };
		}
		let data;
		try { data = JSON.parse(stdout); } catch { return { status: 'unavailable', detail: 'npm verifier returned an unsupported response' }; }
		if (!Array.isArray(data.invalid) || !Array.isArray(data.missing) || !Array.isArray(data.verified)) return { status: 'unavailable', detail: 'npm verifier returned an unsupported response' };
		if (data.invalid.length) return { status: 'invalid', detail: 'npm rejected a signature or attestation' };
		const entry = data.verified.find(item => item.name === name && item.version === version && item.location === `node_modules/${name}`);
		if (!entry) {
			try { const metadata = await fetchJson(`https://registry.npmjs.org/${encodeURIComponent(name)}/${encodeURIComponent(version)}`, true); if (metadata && !metadata.dist?.attestations) return { status: 'missing', detail: 'npm registry does not advertise a provenance attestation' }; } catch { /* A failed lookup is not evidence of absence. */ }
			return { status: 'unavailable', detail: 'npm did not verify the requested package' };
		}
		if (!entry.attestations?.provenance) return { status: 'missing', detail: 'no npm provenance attestation' };
		if (!Array.isArray(entry.attestationBundles) || !entry.attestationBundles.some(item => slsa.has(item.predicateType) && item.bundle?.dsseEnvelope)) return { status: 'unavailable', detail: 'npm did not return a verified provenance bundle' };
		return { status: 'verified', detail: 'npm verified the signed registry digest; source repository was not independently verified' };
	} catch { return { status: 'unavailable', detail: 'unable to prepare npm verification' }; }
	finally { try { await exec('trash', [dir], { timeout: 10000 }); } catch { /* Leave scratch data if trash is unavailable. */ } }
}

const maxArtifactSize = 50 * 1024 * 1024;
async function downloadArtifact(url, path) {
	const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(60000) });
	if (!response.ok || !response.body || Number(response.headers.get('content-length')) > maxArtifactSize) throw new Error('Artifact download unavailable or too large');
	const chunks = []; let size = 0;
	for await (const chunk of response.body) { size += chunk.length; if (size > maxArtifactSize) throw new Error('Artifact exceeds size limit'); chunks.push(chunk); }
	await writeFile(path, Buffer.concat(chunks));
}

/** Verify one PyPI file with the separately installed PyPI-recommended verifier. */
export async function checkPyPIProvenance(name, version, repository, fetchMetadata = fetchJson, run = exec, download = downloadArtifact) {
	if (!safePyName.test(name) || !safeVersion.test(version) || !/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/.test(repository)) return { status: 'invalid', detail: 'invalid package identity' };
	try {
		const release = await fetchMetadata(`https://pypi.org/pypi/${encodeURIComponent(name)}/${encodeURIComponent(version)}/json`, true);
		if (!release || !Array.isArray(release.urls)) return { status: 'unavailable', detail: 'PyPI release metadata unavailable' };
		const files = release.urls.filter(x => typeof x.filename === 'string' && /^[A-Za-z0-9_.+-]+$/.test(x.filename) && typeof x.url === 'string' && /^https:\/\/files\.pythonhosted\.org\/packages\/[a-f0-9/]+\/[A-Za-z0-9_.+-]+$/.test(x.url) && x.url.endsWith('/' + x.filename));
		const file = files.find(x => /-py3-none-any\.whl$/.test(x.filename)) || files.find(x => x.filename.endsWith('.whl')) || files.find(x => x.filename.endsWith('.tar.gz'));
		if (!file) return { status: 'unavailable', detail: 'no supported PyPI release file' };
		const provenance = await fetchMetadata(`https://pypi.org/integrity/${encodeURIComponent(name)}/${encodeURIComponent(version)}/${encodeURIComponent(file.filename)}/provenance`, true);
		if (provenance === null) return { status: 'missing', detail: `no attestation for ${file.filename}` };
		if (!Array.isArray(provenance.attestation_bundles) || !provenance.attestation_bundles.length) return { status: 'invalid', detail: 'malformed PyPI provenance' };
		if (typeof file.size !== 'number' || !Number.isSafeInteger(file.size) || file.size < 0 || file.size > maxArtifactSize) return { status: 'unavailable', detail: 'PyPI artifact size is missing or exceeds 50 MiB' };
		const dir = await mkdtemp(join(tmpdir(), 'mcps-pypi-'));
		try {
		const artifact = join(dir, file.filename);
		await download(file.url, artifact);
		try { await run('pypi-attestations', ['verify', 'pypi', '--repository', repository, artifact], { timeout: 60000, maxBuffer: 1024 * 1024 }); }
		catch (error) { const failure = /** @type {any} */ (error); const text = String(failure.stderr || '') + String(failure.stdout || ''); if (/Verification failed|Invalid provenance/i.test(text)) return { status: 'invalid', detail: `PyPI verifier rejected ${file.filename}` }; return { status: 'unavailable', detail: `could not verify ${file.filename}; install pypi-attestations and check network access` }; }
		return { status: 'verified', detail: `PyPI verifier accepted ${file.filename} for ${repository}` };
		} finally { try { await exec('trash', [dir], { timeout: 10000 }); } catch { /* Leave scratch data if trash is unavailable. */ } }
	} catch { return { status: 'unavailable', detail: 'PyPI provenance lookup failed' }; }
}
