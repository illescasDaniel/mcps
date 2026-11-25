import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDiscovery, fetchJson, goCandidate, repository, serverCandidates } from '../src/discovery.js';

test('given repository shorthand and GitHub URL, when resolved, then both identify the repository', () => {
	assert.equal(repository('owner/repo').url, 'https://github.com/owner/repo');
	assert.equal(repository('https://github.com/owner/repo.git').name, 'repo');
	assert.throws(() => repository('../repo'));
	assert.equal(repository('http://localhost:3000/mcp').endpoint, 'http://localhost:3000/mcp');
});

test('given remote metadata, when parsed, then literal headers and required inputs are preserved', () => {
	const result = serverCandidates({ name: 'io.github.owner/server', description: 'Test server', version: '1.0.0', remotes: [{ type: 'streamable-http', url: 'https://example.com/mcp', headers: [{ name: 'X-Fixed', value: 'value' }, { name: 'Authorization', isRequired: true }] }] }, 'server.json')[0];
	assert.equal(result.server.headers['X-Fixed'], 'value'); assert.deepEqual(result.requiredHeaders, ['Authorization']);
});

test('given invalid package metadata, when parsed, then it is rejected', () => {
	assert.throws(() => serverCandidates({ name: 'io.github.owner/server', description: 'Test', version: '1.0.0', packages: [{ registryType: 'npm', identifier: '--malicious', version: '1.0.0', transport: { type: 'stdio' } }] }, 'server.json'));
});

test('given an oversized response, when fetched, then it is rejected before parsing', async () => {
	const original = globalThis.fetch;
	try { globalThis.fetch = async () => new Response('{}', { headers: { 'content-length': String(2 * 1024 * 1024 + 1) } }); await assert.rejects(fetchJson('https://example.test'), /size limit/); }
	finally { globalThis.fetch = original; }
});

test('given a network timeout, when fetching metadata, then the error is surfaced', async () => {
	const original = globalThis.fetch;
	try { globalThis.fetch = async () => { throw new DOMException('timed out', 'TimeoutError'); }; await assert.rejects(fetchJson('https://example.test'), { name: 'TimeoutError' }); }
	finally { globalThis.fetch = original; }
});

test('given no exact registry match, when searching, then the condition is reported', async () => {
	const original = globalThis.fetch; const messages = [];
	try {
		globalThis.fetch = async () => Response.json({ servers: [{ server: { repository: { url: 'https://github.com/other/repo' } } }], metadata: {} });
		const result = await createDiscovery(x => messages.push(x)).findRegistryCandidates(repository('owner/repo'));
		assert.deepEqual(result, []); assert.ok(messages.some(x => /no exact/i.test(x)));
	} finally { globalThis.fetch = original; }
});

test('given metadata redirects, when fetching, then same-host redirects are bounded', async () => {
	const original = globalThis.fetch; let calls = 0;
	try {
		globalThis.fetch = async () => { calls++; return calls === 1 ? new Response(null, { status: 302, headers: { location: '/final' } }) : Response.json({ ok: true }); };
		assert.deepEqual(await fetchJson('https://example.test/start'), { ok: true }); assert.equal(calls, 2);
		globalThis.fetch = async () => new Response(null, { status: 302, headers: { location: '/again' } });
		await assert.rejects(fetchJson('https://example.test/start'), /redirect limit/);
	} finally { globalThis.fetch = original; }
});

test('given Go metadata, when parsed, then a structured command is produced', () => {
	const result = goCandidate({ version: 1, go: { package: 'github.com/owner/repo/cmd/server', version: 'v1.2.3', requires: ['go', 'gopls'] } }, 'github.com/owner/repo', { name: 'repo', url: 'https://github.com/owner/repo' });
	assert.deepEqual(result.server.args, ['run', 'github.com/owner/repo/cmd/server@v1.2.3']);
	assert.throws(() => goCandidate({ version: 1, go: { package: 'github.com/owner/repo/../bad', version: 'latest', requires: [] } }, 'github.com/owner/repo', { name: 'repo' }));
});

test('given npm metadata, when parsed, then the version and required inputs are preserved', () => {
	const input = { name: 'io.github.owner/server', description: 'Test server', version: '1.0.0', packages: [{ registryType: 'npm', identifier: '@owner/server', version: '1.0.0', transport: { type: 'stdio' } }] };
	assert.equal(serverCandidates(input, 'server.json')[0].package.spec, '@owner/server@1.0.0');
	input.packages[0].environmentVariables = [{ name: 'TOKEN', isRequired: true }];
	assert.deepEqual(serverCandidates(input, 'server.json')[0].requiredEnv, ['TOKEN']);
});
