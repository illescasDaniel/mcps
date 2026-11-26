import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { config } from '../src/adapters.js';
import { createDiscovery, serverCandidates } from '../src/discovery.js';

const repo = { owner: 'owner', name: 'repo', url: 'https://github.com/owner/repo' };

async function withFetch(handler, run) {
	const original = globalThis.fetch; globalThis.fetch = async url => handler(String(url));
	try { return await run(); } finally { globalThis.fetch = original; }
}

test('given a typed secret and an existing world-readable config, when writing, then the file ends up owner-only', async () => {
	const cwd = process.cwd(); const dir = await mkdtemp(join(tmpdir(), 'mcps-secret-')); process.chdir(dir);
	try {
		await writeFile('.mcp.json', '{}', { mode: 0o644 });
		await config.write('claude-code', 'project', 'srv', { type: 'stdio', command: 'node', args: [], env: { KEY: 'secret' } }, true);
		assert.equal((await stat('.mcp.json')).mode & 0o777, 0o600);
	} finally { process.chdir(cwd); }
});

test('given a typed secret and no config yet, when writing, then the new file is created owner-only', async () => {
	const cwd = process.cwd(); const dir = await mkdtemp(join(tmpdir(), 'mcps-secret-new-')); process.chdir(dir);
	try {
		await config.write('cursor', 'project', 'srv', { type: 'http', url: 'https://example.test/mcp', headers: { Authorization: 'Bearer x' } }, true);
		assert.equal((await stat('.cursor/mcp.json')).mode & 0o777, 0o600);
	} finally { process.chdir(cwd); }
});

test('given an identical secret-bearing entry, when protect runs, then loose permissions are repaired', async () => {
	const cwd = process.cwd(); const dir = await mkdtemp(join(tmpdir(), 'mcps-protect-')); process.chdir(dir);
	try {
		const server = { type: 'stdio', command: 'node', args: [], env: { KEY: 'secret' } };
		await config.write('claude-code', 'project', 'srv', server);
		assert.equal((await stat('.mcp.json')).mode & 0o777 & 0o044, 0o044);
		await config.protect('claude-code', 'project');
		assert.equal((await stat('.mcp.json')).mode & 0o777, 0o600);
	} finally { process.chdir(cwd); }
});

test('given a registry cursor that never advances, when searching, then the search is reported incomplete', async () => {
	await withFetch(() => Response.json({ servers: [], metadata: { nextCursor: 'same' } }), async () => {
		await assert.rejects(createDiscovery().findRegistryCandidates(repo, true), /Registry search incomplete/);
		assert.deepEqual(await createDiscovery(() => {}).findRegistryCandidates(repo, false), []);
	});
});

test('given endless distinct cursors, when searching, then the page limit stops it', async () => {
	let n = 0; const messages = [];
	await withFetch(() => Response.json({ servers: [], metadata: { nextCursor: `c${n++}` } }), async () => {
		await assert.rejects(createDiscovery(m => messages.push(m)).findRegistryCandidates(repo, true), /incomplete/);
	});
	assert.ok(n <= 11); assert.ok(messages.some(m => /page limit/.test(m)));
});

test('given a malformed registry envelope, when searching under --yes, then it fails closed', async () => {
	await withFetch(() => Response.json({ servers: 'nope' }), async () => {
		await assert.rejects(createDiscovery().findRegistryCandidates(repo, true), /incomplete/);
	});
});

test('given npm versions, when pinning, then only strict SemVer counts as exact', () => {
	const pkg = version => ({ name: 'io.github.owner/server', description: 'Test server', version: '1.0.0', packages: [{ registryType: 'npm', identifier: 'pkg', version, transport: { type: 'stdio' } }] });
	const pinned = version => { try { return serverCandidates(pkg(version), 's')[0].pinned; } catch { return false; } };
	assert.equal(pinned('1.2.3'), true); assert.equal(pinned('1.2.3-rc.1'), true); assert.equal(pinned('1.2.3+build.5'), true);
	for (const bad of ['01.2.3', '1.02.3', '1.2', '1.x', 'next', '1.2.3-01', 'latest']) assert.equal(pinned(bad), false, bad);
});

test('given pypi versions, when pinning, then valid exact releases count', () => {
	const pkg = version => ({ name: 'io.github.owner/server', description: 'Test server', version: '1.0.0', packages: [{ registryType: 'pypi', identifier: 'pkg', version, transport: { type: 'stdio' } }] });
	const pinned = version => { try { return serverCandidates(pkg(version), 's')[0].pinned; } catch { return false; } };
	for (const good of ['1.0', '2024.1.1', '1.0.post1', '1.0rc1']) assert.equal(pinned(good), true, good);
	for (const bad of ['1.*', 'latest', '1.0.']) assert.equal(pinned(bad), false, bad);
});

test('given an npm dist-tag version, when enriching, then executables come from the latest release the unpinned spec would launch', async () => {
	const urls = [];
	const manifest = JSON.stringify({ name: 'io.github.owner/repo', description: 'd', version: '1.0.0', packages: [{ registryType: 'npm', identifier: 'pkg', version: 'next', transport: { type: 'stdio' } }] });
	await withFetch(url => { urls.push(url); if (url.includes('raw.githubusercontent.com')) return new Response(manifest); return Response.json({ repository: 'https://github.com/owner/repo', bin: { pkg: 'x.js' } }); }, async () => {
		const [candidate] = await createDiscovery().readServerManifest(repo);
		assert.equal(candidate.pinned, false);
		assert.equal(candidate.package.spec, 'pkg');
	});
	assert.ok(urls.some(u => u.endsWith('/pkg/latest'))); assert.ok(!urls.some(u => u.endsWith('/pkg/next')));
});
