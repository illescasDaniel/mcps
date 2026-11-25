import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDiscovery, normalizeRepoUrl, repository, serverCandidates } from '../src/discovery.js';
import { install } from '../src/install.js';

const base = { name: 'io.github.owner/server', description: 'Test server', version: '1.0.0' };
const request = { source: 'owner/repo', agents: ['codex'], scope: 'project', args: [], env: {}, yes: true, overwrite: false };
function fixture(candidate, inputs = {}) {
	const writes = []; const messages = [];
	return { writes, messages, discovery: { resolve: async () => ({ owner: 'owner', name: 'repo', url: 'https://github.com/owner/repo' }), readServerManifest: async () => candidate, findRegistryCandidates: async () => [], findPackageCandidates: async () => [] }, interaction: { isInteractive: () => false, report: message => messages.push(message), chooseCandidate: async () => null, chooseAgents: async () => null, confirmPreview: async () => true, confirmOverwrite: async () => false, inputValue: async label => inputs[label] ?? '', inputSecret: async label => inputs[label] ?? '' }, runtime: { detectAgents: async () => [], hasExecutable: async () => true }, config: { inspect: async () => ({ kind: 'absent' }), write: async (...args) => writes.push(args) } };
}

test('given a 2025-07-09 server.json, when parsed, then snake_case inputs and status are normalized', () => {
	const [candidate] = serverCandidates({
		$schema: 'https://static.modelcontextprotocol.io/schemas/2025-07-09/server.schema.json',
		...base, status: 'active',
		packages: [{ registry_type: 'npm', identifier: 'pkg', version: '1.0.0', transport: { type: 'stdio' }, environment_variables: [{ name: 'TOKEN', is_required: false, is_secret: true }] }]
	}, 'server.json');
	assert.equal(candidate.server.command, 'npx');
	assert.equal(candidate.pendingEnv[0].isRequired, false);
	assert.equal(candidate.pendingEnv[0].isSecret, true);
});

test('given unsupported package types, when parsed, then they are skipped without aborting', () => {
	const [candidate] = serverCandidates({ ...base, packages: [
		{ registryType: 'oci', identifier: 'ghcr.io/owner/server:latest', transport: { type: 'stdio' } },
		{ registryType: 'npm', identifier: 'pkg', version: '1.0.0', transport: { type: 'stdio' } }
	] }, 'server.json');
	assert.equal(candidate.package.identifier, 'pkg');
});

test('given GitHub URL variants, when normalized, then they identify the same repository', () => {
	const expected = 'https://github.com/owner/repo';
	for (const url of [
		'git+https://github.com/owner/repo.git',
		'git+ssh://git@github.com/owner/repo.git',
		'git@github.com:owner/repo.git',
		'ssh://git@github.com/owner/repo',
		'https://github.com/owner/repo/'
	]) assert.equal(normalizeRepoUrl(url), expected);
});

test('given a GitHub tree URL, when resolved, then ref and subpath are captured', () => {
	for (const source of ['https://github.com/modelcontextprotocol/servers/tree/main/src/filesystem', 'modelcontextprotocol/servers/tree/main/src/filesystem']) {
		const repo = repository(source);
		assert.equal(repo.owner, 'modelcontextprotocol');
		assert.equal(repo.name, 'servers');
		assert.equal(repo.ref, 'main');
		assert.equal(repo.subpath, 'src/filesystem');
	}
	assert.throws(() => repository('owner/repo/tree/main/../secret'), /Invalid repository URL/);
});

test('given metadata with only unsupported package types, when parsed, then the error names them', () => {
	assert.throws(() => serverCandidates({ ...base, packages: [{ registryType: 'oci', identifier: 'docker.io/owner/server:1.0.0', transport: { type: 'stdio' } }] }, 'server.json'), /unsupported package types: oci/);
});

test('given a license field or a placeholder version, when parsed, then metadata is accepted or rejected clearly', () => {
	const [candidate] = serverCandidates({ ...base, license: 'MIT', packages: [{ registryType: 'npm', identifier: 'pkg', version: '1.0.0', transport: { type: 'stdio' } }] }, 'server.json');
	assert.equal(candidate.package.version, '1.0.0');
	assert.throws(() => serverCandidates({ ...base, packages: [{ registryType: 'pypi', identifier: 'pkg', version: '$VERSION', transport: { type: 'stdio' } }] }, 'server.json'), /Unsupported package version: \$VERSION/);
});

test('given a short repository name, when searching the registry, then the owner is included in the query', async () => {
	const original = globalThis.fetch; const urls = [];
	try {
		globalThis.fetch = async url => { urls.push(String(url)); return Response.json({ servers: [], metadata: {} }); };
		await createDiscovery().findRegistryCandidates(repository('stripe/ai'));
		assert.ok(urls.some(url => url.includes('search=stripe%2Fai')), urls.join(' '));
	} finally { globalThis.fetch = original; }
});

test('given top-level environment variables, when parsed, then packages inherit them and can override them', () => {
	const [candidate] = serverCandidates({ ...base, environmentVariables: [{ name: 'SHARED', value: 'x' }, { name: 'OVERRIDE', value: 'a' }], packages: [{ registryType: 'npm', identifier: 'pkg', version: '1.0.0', transport: { type: 'stdio' }, environmentVariables: [{ name: 'OVERRIDE', value: 'b' }] }] }, 'server.json');
	assert.equal(candidate.server.env.SHARED, 'x');
	assert.equal(candidate.server.env.OVERRIDE, 'b');
});

test('given remote URL variables, when installed, then they are resolved or fail clearly', async () => {
	const doc = { ...base, remotes: [{ type: 'streamable-http', url: 'https://{api_host}/mcp', variables: { api_host: { isRequired: true, choices: ['a.example', 'b.example'] } } }] };
	const [remote] = serverCandidates(doc, 'server.json');
	assert.deepEqual(remote.pendingUrlVariables.map(x => x.name), ['api_host']);
	await assert.rejects(install(request, fixture(remote)), /Missing required input: api_host/);
	const interactive = fixture(remote, { api_host: 'a.example' });
	interactive.interaction.isInteractive = () => true;
	await install({ ...request, yes: false }, interactive);
	assert.equal(interactive.writes[0][3].url, 'https://a.example/mcp');
	const [withDefault] = serverCandidates({ ...base, remotes: [{ type: 'streamable-http', url: 'https://{api_host}/mcp', variables: { api_host: { default: 'b.example' } } }] }, 'server.json');
	const ports = fixture(withDefault);
	await install(request, ports);
	assert.equal(ports.writes[0][3].url, 'https://b.example/mcp');
});

test('given optional inputs, when non-interactive, then they are skipped', async () => {
	const [stdio] = serverCandidates({ ...base, packages: [{ registryType: 'npm', identifier: 'pkg', version: '1.0.0', transport: { type: 'stdio' }, environmentVariables: [{ name: 'OPTIONAL', valueHint: 'optional' }] }] }, 'server.json');
	stdio.executables = ['pkg'];
	const ports = fixture(stdio);
	await install(request, ports);
	assert.equal(Object.hasOwn(ports.writes[0][3].env, 'OPTIONAL'), false);
	const [remote] = serverCandidates({ ...base, remotes: [{ type: 'streamable-http', url: 'https://example.test/mcp', headers: [{ name: 'Authorization', isSecret: true }] }] }, 'server.json');
	const remotePorts = fixture(remote);
	await install(request, remotePorts);
	assert.equal(Object.hasOwn(remotePorts.writes[0][3].headers, 'Authorization'), false);
});

test('given a transport filter, when installing, then only matching candidates are used', async () => {
	const remote = { name: 'server', source: 'server.json', evidence: [], requires: [], authoritative: true, pinned: true, server: { type: 'http', url: 'https://example.test/mcp', headers: {} } };
	await assert.rejects(install({ ...request, transport: 'stdio' }, fixture(remote)), /No server candidate supports stdio/);
	const ports = fixture(remote);
	await install({ ...request, transport: 'http' }, ports);
	assert.equal(ports.writes[0][3].type, 'http');
});

test('given stdio and remote candidates, when non-interactive, then the stdio package is selected', async () => {
	const stdio = { name: 'server', source: 'server.json', evidence: [], requires: [], authoritative: true, pinned: true, server: { type: 'stdio', command: 'npx', args: ['pkg'], env: {} } };
	const remote = { name: 'server', source: 'server.json', evidence: [], requires: [], authoritative: true, pinned: true, server: { type: 'http', url: 'https://example.test/mcp', headers: {} } };
	const ports = fixture([stdio, remote]);
	await install(request, ports);
	assert.equal(ports.writes[0][3].command, 'npx');
	assert.ok(ports.messages.some(message => /Multiple transports/.test(message)));
});

test('given multiple executables, when one matches the package identifier, then it is selected', async () => {
	const [candidate] = serverCandidates({ ...base, packages: [{ registryType: 'npm', identifier: 'chrome-devtools-mcp', version: '1.0.0', transport: { type: 'stdio' } }] }, 'server.json');
	candidate.executables = ['chrome-devtools-mcp', 'chrome-devtools'];
	const ports = fixture(candidate);
	await install(request, ports);
	assert.deepEqual(ports.writes[0][3].args, ['-y', '--package', 'chrome-devtools-mcp@1.0.0', 'chrome-devtools-mcp']);
});

test('given a repository with ref and subpath, when reading files, then raw URLs include them', async () => {
	const original = globalThis.fetch; const urls = [];
	try {
		globalThis.fetch = async url => { const address = String(url); urls.push(address); return address.includes('raw.githubusercontent.com') ? new Response(JSON.stringify(base)) : new Response(null, { status: 404 }); };
		const repo = { owner: 'owner', name: 'repo', url: 'https://github.com/owner/repo', ref: 'main', subpath: 'src/fs' };
		await assert.rejects(createDiscovery().readServerManifest(repo), /No supported server/);
		assert.ok(urls.includes('https://raw.githubusercontent.com/owner/repo/main/src/fs/server.json'));
	} finally { globalThis.fetch = original; }
});

test('given a monorepo workspace, when discovering packages, then sub-package candidates are found', async () => {
	const original = globalThis.fetch;
	try {
		globalThis.fetch = async url => {
			const address = String(url);
			if (address === 'https://raw.githubusercontent.com/owner/repo/HEAD/package.json') return new Response(JSON.stringify({ name: 'root', private: true, workspaces: ['packages/*'] }));
			if (address.includes('/contents/packages')) return Response.json([{ type: 'dir', name: 'server' }]);
			if (address === 'https://raw.githubusercontent.com/owner/repo/HEAD/packages/server/package.json') return new Response(JSON.stringify({ name: 'pkg', bin: { pkg: 'dist/index.js' } }));
			if (address.includes('registry.npmjs.org/pkg')) return Response.json({ 'dist-tags': { latest: '1.0.0' }, versions: { '1.0.0': { repository: 'https://github.com/owner/repo', bin: { pkg: 'dist/index.js' } } } });
			return new Response(null, { status: 404 });
		};
		const candidates = await createDiscovery().findPackageCandidates(repository('owner/repo'));
		assert.equal(candidates.length, 1);
		assert.equal(candidates[0].name, 'pkg');
		assert.equal(candidates[0].corroborated, true);
	} finally { globalThis.fetch = original; }
});

test('given a Go root main.go, when discovering packages, then a root package candidate is offered', async () => {
	const original = globalThis.fetch;
	try {
		globalThis.fetch = async url => {
			const address = String(url);
			if (address === 'https://raw.githubusercontent.com/owner/repo/HEAD/go.mod') return new Response('module github.com/owner/repo\n');
			if (address === 'https://raw.githubusercontent.com/owner/repo/HEAD/main.go') return new Response('package main\n');
			if (address.includes('/contents/cmd')) return Response.json([]);
			return new Response(null, { status: 404 });
		};
		const candidates = await createDiscovery().findPackageCandidates(repository('owner/repo'));
		assert.equal(candidates.length, 1);
		assert.equal(candidates[0].source, 'Go root package');
		assert.deepEqual(candidates[0].server.args, ['run', 'github.com/owner/repo@latest']);
	} finally { globalThis.fetch = original; }
});

test('given a git+ssh repository URL, when discovering packages, then corroboration succeeds', async () => {
	const original = globalThis.fetch;
	try {
		globalThis.fetch = async url => {
			const address = String(url);
			if (address === 'https://raw.githubusercontent.com/owner/repo/HEAD/package.json') return new Response(JSON.stringify({ name: 'pkg', bin: { pkg: 'dist/index.js' } }));
			if (address.includes('registry.npmjs.org/pkg')) return Response.json({ 'dist-tags': { latest: '1.0.0' }, versions: { '1.0.0': { repository: 'git+ssh://git@github.com/owner/repo.git', bin: { pkg: 'dist/index.js' } } } });
			return new Response(null, { status: 404 });
		};
		const [candidate] = await createDiscovery().findPackageCandidates(repository('owner/repo'));
		assert.equal(candidate.corroborated, true);
	} finally { globalThis.fetch = original; }
});
