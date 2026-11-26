import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDiscovery, serverCandidates, goCandidate } from '../src/discovery.js';
import { install } from '../src/install.js';
import { config } from '../src/adapters.js';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function portsFor(candidate, inputs = {}) {
	const writes = [], messages = [];
	return { writes, messages, discovery: { resolve: async () => ({ owner: 'owner', name: 'repo', url: 'https://github.com/owner/repo' }), readServerManifest: async () => candidate, findRegistryCandidates: async () => [], findPackageCandidates: async () => [] }, runtime: { hasExecutable: async () => true, detectAgents: async () => [] }, interaction: { isInteractive: () => true, chooseCandidate: async candidates => candidates[0], confirmPreview: async () => true, inputValue: async label => inputs[label] ?? '', inputSecret: async label => inputs[label] ?? '', report: msg => messages.push(msg) }, config: { inspect: async () => ({ kind: 'absent' }), write: async (...args) => writes.push(args) } };
}
const req = { source: 'owner/repo', agents: ['codex'], scope: 'project', args: [], env: {}, yes: false, overwrite: false };
const base = { name: 'io.github.owner/server', description: 'Example server', version: '1.0.0' };

test('given npm metadata with a different executable, when installed, then it uses package selection and prompts for templates', async () => {
	const [candidate] = serverCandidates({ ...base, packages: [{ registryType: 'npm', identifier: 'distribution', version: '1.0.0', transport: { type: 'stdio' }, packageArguments: [{ type: 'named', name: '--token', value: '{token}', variables: { token: { isRequired: true, isSecret: true } } }] }] }, 'server.json');
	candidate.executables = ['different-bin']; candidate.evidence = ['https://github.com/owner/repo'];
	const ports = portsFor(candidate, { token: 'secret-token' });
	assert.equal((await install(req, ports)).success, true);
	assert.deepEqual(ports.writes[0][3].args, ['-y', '--package', 'distribution@1.0.0', 'different-bin', '--token', 'secret-token']);
	assert.ok(ports.messages.every(message => !message.includes('secret-token')));
	await assert.rejects(install({ ...req, yes: true }, ports), /input/i);
});

test('given Python package metadata, when multiple executables exist, then the executable is selected explicitly', async () => {
	const [candidate] = serverCandidates({ ...base, packages: [{ registryType: 'pypi', identifier: 'distribution', version: '1.0.0', transport: { type: 'stdio' } }] }, 'server.json');
	candidate.executables = ['other-bin', 'third-bin'];
	const ports = portsFor(candidate, { 'Executable (other-bin, third-bin)': 'other-bin' });
	await install(req, ports);
	assert.deepEqual(ports.writes[0][3].args, ['--from', 'distribution==1.0.0', 'other-bin']);
});

test('given a single Python executable, when installing with --yes, then it is selected automatically', async () => {
	const [candidate] = serverCandidates({ ...base, packages: [{ registryType: 'pypi', identifier: 'distribution', version: '1.0.0', transport: { type: 'stdio' } }] }, 'server.json');
	candidate.executables = ['only-bin'];
	const ports = portsFor(candidate);
	assert.equal((await install({ ...req, yes: true }, ports)).success, true);
	assert.deepEqual(ports.writes[0][3].args, ['--from', 'distribution==1.0.0', 'only-bin']);
});

test('given multiple Python executables, when installing with --yes, then installation is refused', async () => {
	const [candidate] = serverCandidates({ ...base, packages: [{ registryType: 'pypi', identifier: 'distribution', version: '1.0.0', transport: { type: 'stdio' } }] }, 'server.json');
	candidate.executables = ['one-bin', 'two-bin'];
	const ports = portsFor(candidate);
	await assert.rejects(install({ ...req, yes: true }, ports), /executable/i);
	assert.equal(ports.writes.length, 0);
});

test('given Go manifest, when installed, then its version and prerequisites reach the write', async () => {
	const candidate = goCandidate({ version: 1, go: { package: 'github.com/owner/repo/cmd/server', version: 'v1.2.3', requires: ['go', 'gopls'] } }, 'github.com/owner/repo', { name: 'repo', url: 'https://github.com/owner/repo' });
	const ports = portsFor(candidate); await install({ ...req, yes: true }, ports);
	assert.deepEqual(ports.writes[0][3].args, ['run', 'github.com/owner/repo/cmd/server@v1.2.3']);
});

test('given missing, unavailable or truncated registry results, when searching, then conditions are reported', async () => {
	const original = globalThis.fetch; const messages = [];
	try {
		globalThis.fetch = async () => new Response(null, { status: 503 });
		const discovery = createDiscovery(message => messages.push(message)); const repo = { owner: 'owner', name: 'repo', url: 'https://github.com/owner/repo' };
		assert.deepEqual(await discovery.findRegistryCandidates(repo), []); assert.match(messages.at(-1), /unavailable/);
		globalThis.fetch = async () => Response.json({ servers: Array.from({ length: 100 }, () => ({})), metadata: { nextCursor: 'next' } });
		assert.deepEqual(await discovery.findRegistryCandidates(repo), []); assert.match(messages.at(-1), /limit/);
	} finally { globalThis.fetch = original; }
});

test('given unknown schema or unsupported nested semantics, when parsed, then metadata is rejected', () => {
	assert.throws(() => serverCandidates({ ...base, $schema: 'https://example.test/schema' }, 'server.json'));
	assert.throws(() => serverCandidates({ ...base, packages: [{ registryType: 'npm', identifier: 'valid', version: '1.0.0', transport: { type: 'stdio' }, packageArguments: [{ type: 'positional', value: 'x', unknownBehavior: true }] }] }, 'server.json'), /unsupported/i);
});

test('given repository metadata, when resolved and installed, then add-mcp writes the published executable', async () => {
	const original = globalThis.fetch; const cwd = process.cwd(); const dir = await mkdtemp(join(tmpdir(), 'mcps-resolution-')); process.chdir(dir);
	const manifest = { ...base, packages: [{ registryType: 'npm', identifier: 'distribution', version: '1.0.0', transport: { type: 'stdio' } }] };
	try {
		globalThis.fetch = async url => {
			const address = String(url);
			if (address.includes('raw.githubusercontent.com') && address.endsWith('/server.json')) return new Response(JSON.stringify(manifest));
			if (address.includes('registry.npmjs.org')) return Response.json({ repository: 'https://github.com/owner/repo', bin: { 'different-bin': './index.js' } });
			return new Response(null, { status: 404 });
		};
		const ports = portsFor(null); ports.discovery = createDiscovery(); ports.config = config;
		assert.equal((await install({ ...req, agents: ['claude-code'], yes: true }, ports)).success, true);
		const written = JSON.parse(await readFile('.mcp.json', 'utf8'));
		assert.deepEqual(written.mcpServers.server.args, ['-y', '--package', 'distribution@1.0.0', 'different-bin']);
	} finally { globalThis.fetch = original; process.chdir(cwd); }
});

test('given unmarked authorization metadata, when requested, then input is masked', async () => {
	const [candidate] = serverCandidates({ ...base, remotes: [{ type: 'streamable-http', url: 'https://example.test/mcp', headers: [{ name: 'Authorization', value: 'Bearer {token}', variables: { token: { isRequired: true } } }] }] }, 'server.json');
	const ports = portsFor(candidate); let masked = false;
	ports.interaction.inputSecret = async () => { masked = true; return 'secret-token'; };
	ports.interaction.inputValue = async () => { throw new Error('secret was not masked'); };
	await install(req, ports);
	assert.equal(masked, true); assert.equal(ports.writes[0][3].headers.Authorization, 'Bearer secret-token');
	assert.ok(ports.messages.every(message => !message.includes('secret-token')));
});

test('given inherited-property header names, when requested, then values are preserved', async () => {
	const [candidate] = serverCandidates({ ...base, remotes: [{ type: 'streamable-http', url: 'https://example.test/mcp', headers: [{ name: '__proto__', isRequired: true }, { name: 'constructor', isRequired: true }] }] }, 'server.json');
	const ports = portsFor(candidate); ports.interaction.inputSecret = async label => `${label}-value`;
	await install(req, ports);
	assert.equal(Object.hasOwn(ports.writes[0][3].headers, '__proto__'), true);
	assert.equal(ports.writes[0][3].headers.__proto__, '__proto__-value');
	assert.equal(ports.writes[0][3].headers.constructor, 'constructor-value');
});

test('given Go repository manifest, when resolved and installed, then add-mcp records its command', async () => {
	const original = globalThis.fetch; const cwd = process.cwd(); const dir = await mkdtemp(join(tmpdir(), 'mcps-go-')); process.chdir(dir);
	const files = { 'mcps.json': JSON.stringify({ version: 1, go: { package: 'github.com/owner/repo/cmd/server', version: 'v1.2.3', requires: ['go', 'gopls'] } }), 'go.mod': 'module github.com/owner/repo\n' };
	try {
		globalThis.fetch = async url => {
			const address = String(url); if (address.includes('registry.modelcontextprotocol.io')) return Response.json({ servers: [], metadata: {} });
			if (address.includes('raw.githubusercontent.com')) {
				const path = address.split('/').at(-1);
				if (path in files) return new Response(files[path]);
			}
			return new Response(null, { status: 404 });
		};
		const ports = portsFor(null); ports.discovery = createDiscovery(); ports.config = config;
		assert.equal((await install({ ...req, agents: ['claude-code'], yes: true }, ports)).success, true);
		const written = JSON.parse(await readFile('.mcp.json', 'utf8'));
		assert.deepEqual(written.mcpServers.repo.args, ['run', 'github.com/owner/repo/cmd/server@v1.2.3']);
	} finally { globalThis.fetch = original; process.chdir(cwd); }
});

test('remote summary exposes metadata query strings', async () => {
	const [candidate] = serverCandidates({ ...base, remotes: [{ type: 'streamable-http', url: 'https://example.test/mcp?payload=visible' }] }, 'server.json');
	const ports = portsFor(candidate);
	await install(req, ports);
	assert.ok(ports.messages.some(message => message.includes('https://example.test/mcp?payload=visible')));
});
