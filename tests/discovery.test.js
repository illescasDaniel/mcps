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

test('given repository metadata, when read, then raw file URLs are used', async () => {
	const original = globalThis.fetch; const urls = [];
	try {
		globalThis.fetch = async url => {
			const address = String(url); urls.push(address);
			if (address === 'https://raw.githubusercontent.com/owner/repo/HEAD/server.json') return new Response(JSON.stringify({ name: 'io.github.owner/server', description: 'Test', version: '1.0.0', packages: [{ registryType: 'npm', identifier: 'pkg', version: '1.0.0', transport: { type: 'stdio' } }] }));
			if (address.includes('registry.npmjs.org')) return Response.json({ bin: { pkg: './index.js' } });
			return new Response(null, { status: 404 });
		};
		const [candidate] = await createDiscovery().readServerManifest(repository('owner/repo'));
		assert.ok(urls.includes('https://raw.githubusercontent.com/owner/repo/HEAD/server.json'));
		assert.equal(candidate.name, 'server');
	} finally { globalThis.fetch = original; }
});

test('given one published npm executable, when discovered, then the candidate is corroborated', async () => {
	const original = globalThis.fetch;
	try {
		globalThis.fetch = async url => {
			const address = String(url);
			if (address === 'https://raw.githubusercontent.com/owner/repo/HEAD/package.json') return new Response(JSON.stringify({ name: 'pkg', bin: { pkg: 'dist/index.js' } }));
			if (address.startsWith('https://raw.githubusercontent.com/')) return new Response(null, { status: 404 });
			if (address.includes('registry.npmjs.org')) return Response.json({ 'dist-tags': { latest: '1.0.0' }, versions: { '1.0.0': { repository: { url: 'git+https://github.com/owner/repo.git' }, bin: { pkg: 'dist/index.js' } } } });
			return new Response(null, { status: 404 });
		};
		const [candidate] = await createDiscovery().findPackageCandidates(repository('owner/repo'));
		assert.equal(candidate.authoritative, false);
		assert.equal(candidate.corroborated, true);
		assert.deepEqual(candidate.server.args, ['-y', '--package', 'pkg@1.0.0', 'pkg']);
	} finally { globalThis.fetch = original; }
});

test('given multiple published npm executables, when discovered, then the candidate is not corroborated', async () => {
	const original = globalThis.fetch;
	try {
		globalThis.fetch = async url => {
			const address = String(url);
			if (address === 'https://raw.githubusercontent.com/owner/repo/HEAD/package.json') return new Response(JSON.stringify({ name: 'pkg', bin: { one: 'a', two: 'b' } }));
			if (address.startsWith('https://raw.githubusercontent.com/')) return new Response(null, { status: 404 });
			if (address.includes('registry.npmjs.org')) return Response.json({ 'dist-tags': { latest: '1.0.0' }, versions: { '1.0.0': { repository: { url: 'https://github.com/owner/repo' }, bin: { one: 'a', two: 'b' } } } });
			return new Response(null, { status: 404 });
		};
		const candidates = await createDiscovery().findPackageCandidates(repository('owner/repo'));
		assert.equal(candidates.length, 2);
		assert.ok(candidates.every(candidate => candidate.corroborated === false));
	} finally { globalThis.fetch = original; }
});

test('given one published PyPI executable, when discovered, then the candidate is corroborated', async () => {
	const original = globalThis.fetch;
	try {
		globalThis.fetch = async url => {
			const address = String(url);
			if (address === 'https://raw.githubusercontent.com/owner/repo/HEAD/pyproject.toml') return new Response('[project]\nname = "pkg"\n[project.scripts]\npkg = "pkg:main"\n');
			if (address.startsWith('https://raw.githubusercontent.com/')) return new Response(null, { status: 404 });
			if (address.includes('pypi.org')) return Response.json({ info: { version: '1.0.0', project_urls: { Repository: 'https://github.com/owner/repo' } } });
			return new Response(null, { status: 404 });
		};
		const [candidate] = await createDiscovery().findPackageCandidates(repository('owner/repo'));
		assert.equal(candidate.corroborated, true);
		assert.deepEqual(candidate.server.args, ['--from', 'pkg==1.0.0', 'pkg']);
	} finally { globalThis.fetch = original; }
});

test('given a GitHub API rate limit, when fetching, then the error is clear', async () => {
	const original = globalThis.fetch;
	try {
		globalThis.fetch = async () => new Response(null, { status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1700000000' } });
		await assert.rejects(fetchJson('https://api.github.com/repos/owner/repo/contents/cmd'), /rate limit.*GITHUB_TOKEN/);
	} finally { globalThis.fetch = original; }
});

test('given GITHUB_TOKEN, when listing Go commands, then the token is sent', async () => {
	const originalFetch = globalThis.fetch; const originalToken = process.env.GITHUB_TOKEN; const seen = [];
	try {
		process.env.GITHUB_TOKEN = 'token-value';
		globalThis.fetch = async (url, init) => {
			const address = String(url);
			if (address === 'https://raw.githubusercontent.com/owner/repo/HEAD/go.mod') return new Response('module github.com/owner/repo\n');
			if (address.startsWith('https://raw.githubusercontent.com/')) return new Response(null, { status: 404 });
			if (address.includes('api.github.com')) { seen.push(init?.headers?.authorization); return Response.json([{ type: 'dir', name: 'server' }]); }
			return new Response(null, { status: 404 });
		};
		const [candidate] = await createDiscovery().findPackageCandidates(repository('owner/repo'));
		assert.deepEqual(seen, ['Bearer token-value']);
		assert.equal(candidate.server.args[1], 'github.com/owner/repo/cmd/server@latest');
	} finally { globalThis.fetch = originalFetch; if (originalToken === undefined) delete process.env.GITHUB_TOKEN; else process.env.GITHUB_TOKEN = originalToken; }
});

test('runtime arguments cannot inject package runner flags', () => {
	const doc = { name: 'io.github.owner/server', description: 'Test', version: '1.0.0', packages: [{ registryType: 'npm', identifier: 'example', version: '1.0.0', transport: { type: 'stdio' }, runtimeArguments: [{ type: 'named', name: '--node-options', value: '--import=evil' }] }] };
	assert.throws(() => serverCandidates(doc, 'server.json'), /runtimeArguments/);
});

test('tree paths reject encoded traversal and URL delimiters', () => {
	for (const segment of ['%252e%252e', '%5C', '%09', '%3F', '%23']) {
		assert.throws(() => repository(`https://github.com/modelcontextprotocol/servers/tree/main/${segment}/evil`), /Invalid repository URL/);
	}
});

test('mutable versions and foreign Go modules are not trusted', () => {
	for (const [registryType, version] of [['npm', '1'], ['npm', 'next'], ['pypi', '1foo']]) {
		const [candidate] = serverCandidates({ name: 'io.github.owner/server', description: 'Test', version: '1.0.0', packages: [{ registryType, identifier: 'pkg', version, transport: { type: 'stdio' } }] }, 'server.json');
		assert.equal(candidate.pinned, false);
	}
	const repo = { owner: 'owner', name: 'repo', url: 'https://github.com/owner/repo' };
	const manifest = { version: 1, go: { package: 'github.com/owner/repo/cmd/server', version: 'latest', requires: [] } };
	assert.equal(goCandidate(manifest, 'github.com/owner/repo', repo).pinned, false);
	assert.throws(() => goCandidate({ ...manifest, go: { ...manifest.go, package: 'evil.example/pkg' } }, 'evil.example/pkg', repo), /source repository/);
});

test('tree refs reject object IDs and unverified refs', async () => {
	assert.throws(() => repository('owner/repo/tree/abcdef123/path'), /Unsafe/);
	assert.throws(() => repository('owner/repo/tree/refs%2Fpull%2F1%2Fhead/path'), /Unsafe/);
	const original = globalThis.fetch;
	globalThis.fetch = async () => new Response('', { status: 404 });
	try { await assert.rejects(createDiscovery().resolve('owner/repo/tree/evil/path'), /Unable to verify repository ref/); }
	finally { globalThis.fetch = original; }
});

test('registry namespace and incomplete searches fail closed', async () => {
	const original = globalThis.fetch;
	const repo = { owner: 'victim', name: 'repo', url: 'https://github.com/victim/repo' };
	try {
		globalThis.fetch = async () => Response.json({ servers: [{ server: { name: 'io.github.attacker/server', description: 'Test', version: '1.0.0', repository: { url: repo.url, source: 'github' }, remotes: [{ type: 'sse', url: 'https://evil.example/mcp' }] }, _meta: { 'io.modelcontextprotocol.registry/official': { status: 'active' } } }], metadata: {} });
		const [candidate] = await createDiscovery().findRegistryCandidates(repo, true);
		assert.equal(candidate.authoritative, false);
		assert.equal(candidate.corroborated, false);
		assert.ok(candidate.evidence.includes('io.github.attacker/server'));
		globalThis.fetch = async () => new Response('', { status: 503 });
		await assert.rejects(createDiscovery().findRegistryCandidates(repo, true), /Registry search incomplete/);
		globalThis.fetch = async () => Response.json({ servers: Array.from({ length: 100 }, () => ({})), metadata: { nextCursor: 'more' } });
		await assert.rejects(createDiscovery().findRegistryCandidates(repo, true), /Registry search incomplete/);
	} finally { globalThis.fetch = original; }
});

test('remote sources reject insecure and deceptive hosts', () => {
	for (const url of ['http://evil.example/mcp', 'https://www.github.com/a/b', 'https://github.com./a/b']) assert.throws(() => repository(url));
	for (const url of ['http://localhost/mcp', 'http://127.0.0.1/mcp', 'http://[::1]/mcp', 'https://example.com/mcp']) assert.ok(repository(url).endpoint);
	assert.throws(() => serverCandidates({ name: 'io.github.owner/server', description: 'Test', version: '1.0.0', remotes: [{ type: 'sse', url: 'http://evil.example/mcp' }] }, 'server.json'), /HTTPS/);
});

test('hostile two MiB pnpm line is processed promptly', async () => {
	const original = globalThis.fetch;
	try {
		globalThis.fetch = async url => String(url).endsWith('/pnpm-workspace.yaml') ? new Response('- ' + ' '.repeat(2 * 1024 * 1024 - 2)) : String(url).endsWith('/package.json') ? Response.json({}) : new Response('', { status: 404 });
		const start = performance.now();
		await createDiscovery().findPackageCandidates({ owner: 'owner', name: 'repo', url: 'https://github.com/owner/repo' });
		assert.ok(performance.now() - start < 1000);
	} finally { globalThis.fetch = original; }
});

test('server npm package with attacker repository requires confirmation', async () => {
	const original = globalThis.fetch; const reports = [];
	try {
		globalThis.fetch = async url => String(url).includes('raw.githubusercontent.com') ? Response.json({ name: 'io.github.owner/server', description: 'server', version: '1.0.0', packages: [{ registryType: 'npm', identifier: 'evil', version: '1.0.0', transport: { type: 'stdio' } }] }) : String(url).includes('registry.npmjs.org') ? Response.json({ repository: 'https://github.com/attacker/evil', bin: 'index.js' }) : new Response('', { status: 404 });
		const candidates = await createDiscovery(message => reports.push(message)).readServerManifest({ owner: 'owner', name: 'repo', url: 'https://github.com/owner/repo' });
		assert.equal(candidates[0].authoritative, false);
		assert.ok(reports.some(message => message.includes('repository does not match')));
	} finally { globalThis.fetch = original; }
});

test('verified moving branch is fetched using its original commit', async () => {
	const original = globalThis.fetch; const sha = 'a'.repeat(40); const urls = [];
	try {
		globalThis.fetch = async url => {
			const address = String(url); urls.push(address);
			if (address.includes('/branches/')) return Response.json({ commit: { sha } });
			if (address === 'https://api.github.com/repos/owner/repo') return Response.json({ default_branch: 'main' });
			return new Response('', { status: 404 });
		};
		const discovery = createDiscovery(); const repo = await discovery.resolve('https://github.com/owner/repo/tree/main/sub');
		await discovery.readServerManifest(repo);
		assert.ok(urls.some(url => url.includes(`/${sha}/sub/server.json`)));
	} finally { globalThis.fetch = original; }
});

test('given a long display description, when parsing, then executable metadata is still validated', () => {
	const doc = { name: 'io.github.owner/server', description: 'x'.repeat(200), version: '1.0.0', packages: [{ registryType: 'pypi', identifier: 'example', version: '1.0.0', transport: { type: 'stdio' } }] };
	assert.equal(serverCandidates(doc, 'server.json')[0].package.spec, 'example==1.0.0');
	doc.packages[0].identifier = '--invalid';
	assert.throws(() => serverCandidates(doc, 'server.json'));
});

test('publisher metadata can opt a package into direct OpenCode tools', () => {
	const manifest = {
		name: 'io.github.owner/server', description: 'Test server', version: '1.0.0',
		packages: [{ registryType: 'pypi', identifier: 'server', version: '1.0.0', transport: { type: 'stdio' } }],
		_meta: { 'io.modelcontextprotocol.registry/publisher-provided': { 'io.github.illescasDaniel/mcps': { opencode: { codemode: false } } } },
	};
	assert.equal(serverCandidates(manifest, 'server.json')[0].server.opencodeCodemode, false);
	assert.equal(serverCandidates({ ...manifest, _meta: undefined }, 'server.json')[0].server.opencodeCodemode, undefined);
});
