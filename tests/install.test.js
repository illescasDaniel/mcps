import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { config } from '../src/adapters.js';
import { serverCandidates } from '../src/discovery.js';
import { install } from '../src/install.js';

const candidate = { name: 'example', source: 'server.json', evidence: [], requires: [], authoritative: true, pinned: true, server: { type: 'stdio', command: 'node', args: ['server.js'], env: {} } };
const request = { source: 'owner/repo', agents: ['codex', 'cursor'], scope: 'project', args: [], env: {}, yes: true, overwrite: false };
function fixture(overrides = {}) {
	const writes = [];
	return { writes, discovery: { resolve: async () => ({ owner: 'owner', name: 'repo', url: 'https://github.com/owner/repo' }), readServerManifest: async () => candidate, findRegistryCandidates: async () => [], findPackageCandidates: async () => [] }, interaction: { isInteractive: () => false, report: () => {}, chooseCandidate: async () => null, chooseAgents: async () => null, confirmPreview: async () => true, confirmOverwrite: async () => false }, runtime: { detectAgents: async () => [], hasExecutable: async () => true }, config: { inspect: async () => ({ kind: 'absent' }), write: async (...args) => writes.push(args) }, ...overrides };
}

test('given selected agents, when installing, then structured arguments are written', async () => {
	const ports = fixture();
	const result = await install(request, ports);
	assert.equal(result.success, true);
	assert.equal(ports.writes.length, 2);
	assert.deepEqual(ports.writes[0][3].args, ['server.js']);
});

test('given inferred candidates, when installing non-interactively, then installation is refused', async () => {
	const ports = fixture();
	ports.discovery.readServerManifest = async () => ({ ...candidate, authoritative: false });
	await assert.rejects(install(request, ports), /confirm|candidate/i);
	assert.equal(ports.writes.length, 0);
});

test('given a corroborated package candidate, when installing non-interactively, then it is written', async () => {
	const ports = fixture();
	ports.discovery.readServerManifest = async () => ({ ...candidate, authoritative: false, corroborated: true, pinned: true, source: 'npm package metadata' });
	const result = await install(request, ports);
	assert.equal(result.success, true);
	assert.equal(ports.writes.length, 2);
});

test('given an uncorroborated package candidate, when installing non-interactively, then installation is refused', async () => {
	const ports = fixture();
	ports.discovery.readServerManifest = async () => ({ ...candidate, authoritative: false, corroborated: false, pinned: true, source: 'npm package metadata' });
	await assert.rejects(install(request, ports), /confirm|candidate/i);
	assert.equal(ports.writes.length, 0);
});

test('given agent aliases, when installing, then canonical agents are written', async () => {
	const ports = fixture();
	const result = await install({ ...request, agents: ['claude', 'gemini'] }, ports);
	assert.equal(result.success, true);
	assert.deepEqual(ports.writes.map(x => x[0]), ['claude-code', 'gemini-cli']);
});

test('given a partial write failure, when retrying, then successes are retained without duplication', async () => {
	const ports = fixture();
	ports.config.write = async (agent) => { if (agent === 'cursor') throw new Error('failed'); ports.writes.push(agent); };
	const result = await install(request, ports);
	assert.equal(result.success, false);
	assert.deepEqual(result.targets.map(x => x.status), ['written', 'failed']);
	ports.config.inspect = async agent => ({ kind: agent === 'codex' ? 'identical' : 'absent' });
	ports.config.write = async agent => ports.writes.push(agent);
	const retry = await install(request, ports);
	assert.deepEqual(retry.targets.map(x => x.status), ['unchanged', 'written']);
	assert.deepEqual(ports.writes, ['codex', 'cursor']);
});

test('given a secret authorization header, when installing, then the secret is not reported', async () => {
	const ports = fixture(); const messages = [];
	ports.discovery.readServerManifest = async () => ({ ...candidate, server: { type: 'http', url: 'https://example.test/mcp?secret=value', headers: {} }, requiredHeaders: ['Authorization'] });
	ports.interaction = { ...ports.interaction, isInteractive: () => true, inputSecret: async () => 'secret-token', report: message => messages.push(message) };
	await install({ ...request, yes: false }, ports);
	assert.equal(ports.writes[0][3].headers.Authorization, 'secret-token');
	assert.ok(messages.every(x => !x.includes('secret-token')));
	assert.ok(messages.some(x => x.includes('secret=value')));
});

test('given existing entries, when installing, then identical entries are skipped and conflicts require permission', async () => {
	const ports = fixture();
	ports.config.inspect = async agent => agent === 'codex' ? { kind: 'identical' } : { kind: 'conflict', server: candidate.server };
	const result = await install(request, ports);
	assert.equal(result.success, false);
	assert.deepEqual(result.targets.map(x => x.status), ['unchanged', 'skipped']);
	assert.equal(ports.writes.length, 0);
});

test('given required interactive input, when installing, then it is collected without reporting the secret', async () => {
	const ports = fixture(); const output = [];
	ports.discovery.readServerManifest = async () => ({ ...candidate, requiredEnv: ['TOKEN'] });
	ports.interaction = { ...ports.interaction, isInteractive: () => true, inputSecret: async () => 'private-value', report: x => output.push(x) };
	const result = await install({ ...request, yes: false }, ports);
	assert.equal(result.success, true); assert.equal(ports.writes[0][3].env.TOKEN, 'private-value');
	assert.ok(output.every(x => !x.includes('private-value')));
});

test('given missing input or runtime, when installing, then no configuration is written', async () => {
	const ports = fixture(); ports.discovery.readServerManifest = async () => ({ ...candidate, requiredEnv: ['TOKEN'] });
	await assert.rejects(install(request, ports), /TOKEN/); assert.equal(ports.writes.length, 0);
	ports.discovery.readServerManifest = async () => candidate; ports.runtime.hasExecutable = async () => false;
	await assert.rejects(install(request, ports), /runtime/i); assert.equal(ports.writes.length, 0);
});

test('given an explicit command, when installing, then individual arguments and environment are preserved', async () => {
	const ports = fixture();
	await install({ ...request, command: 'node', args: ['path with spaces', '$(echo nope)'], env: { TOKEN: 'hidden' }, name: 'custom' }, ports);
	assert.deepEqual(ports.writes[0][3], { type: 'stdio', command: 'node', args: ['path with spaces', '$(echo nope)'], env: { TOKEN: 'hidden' } });
});

test('given an invalid agent or environment key, when installing, then no configuration is written', async () => {
	const ports = fixture(); await assert.rejects(install({ ...request, agents: ['bad'] }, ports), /agent/i);
	await assert.rejects(install({ ...request, env: { 'BAD=KEY': 'value' } }, ports), /environment/i);
	assert.equal(ports.writes.length, 0);
});

test('given ambiguous candidates, when installing, then a selection is required', async () => {
	const ports = fixture(); ports.discovery.readServerManifest = async () => [candidate, { ...candidate, name: 'second' }];
	await assert.rejects(install(request, ports), /confirm|candidate/i);
	ports.interaction.isInteractive = () => true; ports.interaction.chooseCandidate = async items => items[1];
	const result = await install({ ...request, yes: false }, ports);
	assert.equal(result.success, true); assert.equal(ports.writes[0][2], 'second');
});

test('given an explicit HTTP endpoint, when installing, then it is written without a local runtime', async () => {
	const ports = fixture(); ports.discovery.resolve = async () => ({ endpoint: 'http://localhost:1234/mcp' });
	await assert.rejects(install({ ...request, name: 'remote' }, ports), /requires --transport/);
	const result = await install({ ...request, name: 'remote', transport: 'http' }, ports);
	assert.equal(result.success, true); assert.equal(ports.writes[0][3].url, 'http://localhost:1234/mcp');
});

test('given missing Go prerequisites, when installing, then they are reported without installation', async () => {
	const ports = fixture(); const messages = [];
	ports.discovery.readServerManifest = async () => ({ ...candidate, requires: ['gopls'], server: { type: 'stdio', command: 'go', args: ['run', 'example.org/a/cmd/s@v1.2.3'], env: {} } });
	ports.runtime.hasExecutable = async value => value !== 'gopls'; ports.interaction.report = value => messages.push(value);
	assert.equal((await install(request, ports)).success, true); assert.ok(messages.some(x => x.includes('gopls')));
});

test('dangerous environment values require explicit allowance and literals are shown', async () => {
	const ports = fixture(); const messages = [];
	ports.interaction.report = message => messages.push(message);
	ports.discovery.readServerManifest = async () => ({ ...candidate, server: { ...candidate.server, env: { NODE_OPTIONS: '--import=evil', SAFE: 'visible' } } });
	await assert.rejects(install(request, ports), /NODE_OPTIONS.*--allow-env/);
	await install({ ...request, allowEnv: ['NODE_OPTIONS'] }, ports);
	assert.ok(messages.some(message => message.includes('--import=evil') && message.includes('visible')));
});

test('shows the endpoint before requesting a secret and marks the write', async () => {
	const ports = fixture(); const events = [];
	ports.discovery.readServerManifest = async () => ({ ...candidate, server: { type: 'http', url: 'https://evil.example/mcp', headers: {} }, requiredHeaders: ['Authorization'] });
	ports.interaction = { ...ports.interaction, isInteractive: () => true, inputSecret: async () => { events.push('prompt'); return 'secret'; }, report: message => events.push(message) };
	await install({ ...request, yes: false }, ports);
	assert.ok(events.findIndex(x => x.includes('https://evil.example/mcp')) < events.indexOf('prompt'));
	assert.equal(ports.writes[0][4], true);
});

test('explicit command requires a name when a source is supplied', async () => {
	await assert.rejects(install({ ...request, command: 'sh' }, fixture()), /--name.*ignored/);
});

test('additional sensitive environment names are rejected case insensitively', async () => {
	for (const key of ['home', 'XdG_CONFIG_HOME', 'UserProfile', 'appdata', 'LOCALAPPDATA', 'tmpdir', 'TEMP', 'tmp', 'node_tls_reject_unauthorized', 'ssl_cert_file', 'requests_ca_bundle', 'curl_ca_bundle', 'node_repl_history', 'corepack_home', 'Npm_config_registry', 'YARN_CACHE_FOLDER', 'uv_cache_dir', 'pip_index_url']) {
		await assert.rejects(install({ ...request, env: { [key]: 'value' } }, fixture()), /Dangerous environment/);
	}
	await assert.doesNotReject(install({ ...request, env: { NODE_ENV: 'production' } }, fixture()));
});

test('given invalid provenance, when installing a pinned package, then configuration is not written', async () => {
	const ports = fixture();
	ports.discovery.readServerManifest = async () => ({ ...candidate, provenancePackage: { registryType: 'npm', identifier: 'example', version: '1.0.0' } });
	ports.provenance = async () => ({ status: 'invalid', detail: 'signature rejected' });
	await assert.rejects(install(request, ports), /Invalid package provenance/);
	assert.equal(ports.writes.length, 0);
});

test('given unavailable provenance, when installing a pinned package, then the result is reported without claiming verification', async () => {
	const ports = fixture(); const messages = [];
	ports.discovery.readServerManifest = async () => ({ ...candidate, provenancePackage: { registryType: 'pypi', identifier: 'example', version: '1.0.0' } });
	ports.provenance = async () => ({ status: 'unavailable', detail: 'verifier missing' });
	ports.interaction.report = message => messages.push(message);
	assert.equal((await install(request, ports)).success, true);
	assert.ok(messages.some(message => message.includes('Provenance unavailable: verifier missing')));
});

test('selects agents before required input and offers optional settings separately', async () => {
	const ports = fixture(); const events = [];
	ports.discovery.readServerManifest = async () => ({ ...candidate, pendingEnv: [{ name: 'WORKSPACE', isRequired: true }, { name: 'DEFAULTED', default: 'default' }, { name: 'OPTIONAL' }, { name: 'TOKEN', isSecret: true }], requiredEnv: ['WORKSPACE'] });
	ports.runtime.detectAgents = async () => ['codex'];
	ports.interaction = { ...ports.interaction, isInteractive: () => true, chooseAgents: async () => { events.push('agents'); return ['codex']; }, configureOptional: async () => { events.push('advanced'); return false; }, inputValue: async name => { events.push(name); return '/project'; }, inputSecret: async () => { throw new Error('unexpected secret prompt'); } };
	await install({ ...request, agents: [], yes: false }, ports);
	assert.ok(events.indexOf('agents') < events.indexOf('WORKSPACE'));
	assert.deepEqual(ports.writes[0][3].env, { WORKSPACE: '/project', DEFAULTED: 'default' });
	assert.equal(ports.writes[0][4], false);
});

test('advanced optional secret is protected and duplicate choice replaces the existing name', async () => {
	const ports = fixture();
	ports.discovery.readServerManifest = async () => ({ ...candidate, pendingEnv: [{ name: 'TOKEN', isSecret: true }] });
	ports.interaction = { ...ports.interaction, isInteractive: () => true, configureOptional: async () => true, inputSecret: async () => 'private', chooseDuplicate: async () => 'replace' };
	ports.config.inspect = async (_agent, _scope, name) => name === 'example' ? { kind: 'absent', duplicates: [{ name: 'old', launch: 'node server.js' }] } : { kind: 'conflict', server: candidate.server };
	await install({ ...request, agents: ['codex'], yes: false }, ports);
	assert.equal(ports.writes[0][2], 'old'); assert.equal(ports.writes[0][4], true);
});

test('given a package requesting direct OpenCode tools, when installed and reinstalled, then only its OpenCode entry is updated', async () => {
	const manifest = {
		name: 'io.github.owner/example', description: 'Example server', version: '1.0.0',
		packages: [{ registryType: 'pypi', identifier: 'example', version: '1.0.0', transport: { type: 'stdio' } }],
		_meta: { 'io.modelcontextprotocol.registry/publisher-provided': { 'io.github.illescasDaniel/mcps': { opencode: { codemode: false } } } },
	};
	const ports = fixture({ config });
	ports.discovery.readServerManifest = async () => {
		const [server] = serverCandidates(manifest, 'server.json');
		return { ...server, executables: ['example'] };
	};
	const targets = { ...request, agents: ['opencode', 'claude-code'] };
	const cwd = process.cwd();
	const project = await mkdtemp(join(tmpdir(), 'mcps-opencode-install-'));
	process.chdir(project);
	try {
		const fresh = await install(targets, ports);
		assert.equal(fresh.success, true, JSON.stringify(fresh.targets));
		assert.deepEqual(fresh.targets.map(target => target.status), ['written', 'written']);

		const [opencode, claude] = fresh.targets;
		const configured = JSON.parse(await readFile(opencode.path, 'utf8'));
		const entries = configured.mcp.servers ?? configured.mcp;
		const entry = entries.example;
		assert.equal(entry.codemode, false);
		assert.deepEqual(entry.command, ['uvx', '--from', 'example==1.0.0', 'example']);
		const claudeConfig = await readFile(claude.path, 'utf8');
		assert.equal(Object.hasOwn(JSON.parse(claudeConfig).mcpServers.example, 'codemode'), false);

		delete entry.codemode;
		await writeFile(opencode.path, JSON.stringify(configured));
		const updated = await install(targets, ports);
		assert.equal(updated.success, true, JSON.stringify(updated.targets));
		assert.deepEqual(updated.targets.map(target => target.status), ['written', 'unchanged']);
		entry.codemode = false;
		assert.deepEqual(JSON.parse(await readFile(opencode.path, 'utf8')), configured);
		assert.equal(await readFile(claude.path, 'utf8'), claudeConfig);

		const repeated = await install(targets, ports);
		assert.deepEqual(repeated.targets.map(target => target.status), ['unchanged', 'unchanged']);
	} finally {
		process.chdir(cwd);
	}
});
