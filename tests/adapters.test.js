import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, writeFile, symlink, lstat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { config } from '../src/adapters.js';
const run = promisify(execFile);

test('given existing agent settings, when installing twice, then unrelated settings remain and the second entry is identical', async () => {
	const cwd = process.cwd(); const dir = await mkdtemp(join(tmpdir(), 'mcps-test-')); process.chdir(dir);
	try {
		await writeFile('.mcp.json', JSON.stringify({ otherSetting: true, mcpServers: { existing: { command: 'existing' } } }));
		const server = { type: 'stdio', command: 'node', args: ['server.js'], env: {} };
		assert.equal((await config.inspect('claude-code', 'project', 'test', server)).kind, 'absent');
		await config.write('claude-code', 'project', 'test', server);
		const result = JSON.parse(await readFile('.mcp.json', 'utf8'));
		assert.equal(result.otherSetting, true); assert.equal(result.mcpServers.existing.command, 'existing');
		assert.equal((await config.inspect('claude-code', 'project', 'test', server)).kind, 'identical');
	} finally { process.chdir(cwd); }
});

test('given malformed agent configuration, when inspected, then it is not replaced', async () => {
	const cwd = process.cwd(); const dir = await mkdtemp(join(tmpdir(), 'mcps-test-')); process.chdir(dir);
	try {
		await writeFile('.mcp.json', '{broken');
		await assert.rejects(config.inspect('claude-code', 'project', 'test', { type: 'stdio', command: 'node', args: [], env: {} }));
		assert.equal(await readFile('.mcp.json', 'utf8'), '{broken');
	} finally { process.chdir(cwd); }
});

test('given a non-object server container, when inspected, then it is not overwritten', async () => {
	const cwd = process.cwd(); const dir = await mkdtemp(join(tmpdir(), 'mcps-invalid-')); process.chdir(dir);
	try {
		const original = JSON.stringify({ mcpServers: ['valuable'] }); await writeFile('.mcp.json', original);
		await assert.rejects(config.inspect('claude-code', 'project', 'test', { type: 'stdio', command: 'node', args: [], env: {} }));
		assert.equal(await readFile('.mcp.json', 'utf8'), original);
	} finally { process.chdir(cwd); }
});

test('given an unsupported prototype key, when writing, then the adapter rejects it', async () => {
	const headers = Object.create(null); headers.__proto__ = 'secret';
	await assert.rejects(config.write('cursor', 'project', 'test', { type: 'http', url: 'https://example.test', headers }), /unsupported/i);
});

test('given supported project agents, when writing stdio configuration, then every adapter reads it back', async () => {
	const cwd = process.cwd(); const dir = await mkdtemp(join(tmpdir(), 'mcps-all-')); process.chdir(dir);
	try {
		const server = { type: 'stdio', command: 'node', args: ['server.js'], env: { EXAMPLE: 'value' } };
		for (const agent of ['codex', 'claude-code', 'opencode', 'cursor', 'gemini-cli']) {
			await config.write(agent, 'project', 'test', server);
			assert.equal((await config.inspect(agent, 'project', 'test', server)).kind, 'identical', agent);
		}
	} finally { process.chdir(cwd); }
});

test('given each supported agent, when removing a server, then other servers remain and repeated removal is safe', async () => {
	const cwd = process.cwd(); const dir = await mkdtemp(join(tmpdir(), 'mcps-remove-')); process.chdir(dir);
	try {
		const server = { type: 'stdio', command: 'node', args: ['server.js'], env: {} };
		for (const agent of ['codex', 'claude-code', 'opencode', 'cursor', 'gemini-cli']) {
			await config.write(agent, 'project', 'keep', server);
			await config.write(agent, 'project', 'remove', server);
			assert.equal(await config.remove(agent, 'project', 'remove'), true, agent);
			assert.equal(await config.remove(agent, 'project', 'remove'), false, agent);
			assert.equal((await config.inspect(agent, 'project', 'keep', server)).kind, 'identical', agent);
		}
	} finally { process.chdir(cwd); }
});

test('given malformed or symlinked configuration, when removing, then it is not changed', async () => {
	const cwd = process.cwd(); const dir = await mkdtemp(join(tmpdir(), 'mcps-remove-invalid-')); process.chdir(dir);
	try {
		await writeFile('.mcp.json', '{broken');
		await assert.rejects(config.remove('claude-code', 'project', 'test'));
		assert.equal(await readFile('.mcp.json', 'utf8'), '{broken');
		const next = await mkdtemp(join(tmpdir(), 'mcps-remove-link-')); process.chdir(next);
		await symlink(join(dir, '.mcp.json'), '.mcp.json');
		await assert.rejects(config.remove('claude-code', 'project', 'test'), /symlink/i);
	} finally { process.chdir(cwd); }
});

test('given Codex TOML containing comments, when adding or removing, then the file is preserved', async () => {
	const cwd = process.cwd(); const dir = await mkdtemp(join(tmpdir(), 'mcps-toml-')); process.chdir(dir);
	try {
		const { mkdir } = await import('node:fs/promises'); await mkdir('.codex');
		const original = '# important\nmodel = "example"\n[mcp_servers.test]\ncommand = "node"\n';
		await writeFile('.codex/config.toml', original);
		await assert.rejects(config.remove('codex', 'project', 'test'), /preserve comments/);
		await assert.rejects(config.write('codex', 'project', 'new', { type: 'stdio', command: 'node', args: [], env: {} }), /preserve comments/);
		assert.equal(await readFile('.codex/config.toml', 'utf8'), original);
	} finally { process.chdir(cwd); }
});

test('given JSONC comments, when adding or removing, then the file is preserved', async () => {
	const cwd = process.cwd(); const dir = await mkdtemp(join(tmpdir(), 'mcps-jsonc-')); process.chdir(dir);
	try {
		const original = '{"mcpServers": { // keep this\n "test": {"command":"node"}}}';
		await writeFile('.mcp.json', original);
		await assert.rejects(config.remove('claude-code', 'project', 'test'), /preserve comments/);
		await assert.rejects(config.write('claude-code', 'project', 'new', { type: 'stdio', command: 'node', args: [], env: {} }), /preserve comments/);
		assert.equal(await readFile('.mcp.json', 'utf8'), original);
	} finally { process.chdir(cwd); }
});

test('given a global config without an agent detection marker, when inspected, then its entry is still detected', async () => {
	const home = await mkdtemp(join(tmpdir(), 'mcps-home-'));
	const project = await mkdtemp(join(tmpdir(), 'mcps-project-'));
	await writeFile(join(home, '.claude.json'), JSON.stringify({ mcpServers: { test: { command: 'node', args: ['server.js'] } } }));
	const script = `
		process.env.HOME = ${JSON.stringify(home)};
		const { config } = await import(${JSON.stringify(fileURLToPath(new URL('../src/adapters.js', import.meta.url)))});
		const server = { type: 'stdio', command: 'node', args: ['server.js'], env: {} };
		const changed = { ...server, args: ['other.js'] };
		console.log(JSON.stringify([
			(await config.inspect('claude-code', 'global', 'test', server)).kind,
			(await config.inspect('claude-code', 'global', 'test', changed)).kind,
			(await config.inspect('claude-code', 'global', 'missing', server)).kind
		]));`;
	const { stdout } = await run(process.execPath, ['--input-type=module', '-e', script], { cwd: project });
	assert.deepEqual(JSON.parse(stdout.trim()), ['identical', 'conflict', 'absent']);
});


test('project configuration refuses existing and dangling symlinks', async () => {
	const cwd = process.cwd(); const dir = await mkdtemp(join(tmpdir(), 'mcps-link-')); process.chdir(dir);
	try {
		const server = { type: 'stdio', command: 'node', args: [], env: {} };
		await writeFile('target', 'untouched');
		await symlink('target', '.mcp.json');
		await assert.rejects(config.inspect('claude-code', 'project', 'test', server), /symlink/i);
		await assert.rejects(config.write('claude-code', 'project', 'test', server), /symlink/i);
		assert.equal(await readFile('target', 'utf8'), 'untouched');
		const other = await mkdtemp(join(tmpdir(), 'mcps-dangling-')); process.chdir(other);
		await symlink('missing', '.mcp.json');
		await assert.rejects(config.inspect('claude-code', 'project', 'test', server), /symlink/i);
		await assert.rejects(config.write('claude-code', 'project', 'test', server), /symlink/i);
		await assert.rejects(lstat('missing'), { code: 'ENOENT' });
	} finally { process.chdir(cwd); }
});

test('OpenCode refuses symlinks in alternate config paths', async () => {
	const cwd = process.cwd(); const server = { type: 'stdio', command: 'node', args: [], env: {} };
	try {
		for (const path of ['opencode.json', '.opencode']) {
			const dir = await mkdtemp(join(tmpdir(), 'mcps-opencode-')); process.chdir(dir);
			const target = await mkdtemp(join(tmpdir(), 'mcps-target-'));
			await writeFile(join(target, 'opencode.json'), 'untouched');
			await symlink(path === '.opencode' ? target : join(target, 'opencode.json'), path);
			await assert.rejects(config.inspect('opencode', 'project', 'test', server), /symlink/i);
			await assert.rejects(config.write('opencode', 'project', 'test', server), /symlink/i);
			assert.equal(await readFile(join(target, 'opencode.json'), 'utf8'), 'untouched');
		}
		const dir = await mkdtemp(join(tmpdir(), 'mcps-opencode-')); process.chdir(dir);
		await symlink('missing', 'opencode.json');
		await assert.rejects(config.write('opencode', 'project', 'test', server), /symlink/i);
	} finally { process.chdir(cwd); }
});

test('finds differently named registrations with matching normalized package launches', async () => {
	const cwd = process.cwd(); const dir = await mkdtemp(join(tmpdir(), 'mcps-duplicates-')); process.chdir(dir);
	try {
		await writeFile('.mcp.json', JSON.stringify({ mcpServers: { old: { command: 'uvx', args: ['--from', 'example==1.0.0', 'example'] }, other: { command: 'node', args: ['other.js'] } } }));
		const result = await config.inspect('claude-code', 'project', 'new', { type: 'stdio', command: 'uvx', args: ['--from', 'example==2.0.0', 'example'], env: {} });
		assert.deepEqual(result.duplicates.map(x => x.name), ['old']);
		assert.equal(result.path, join(dir, '.mcp.json'));
	} finally { process.chdir(cwd); }
});

test('OpenCode installation sets Code Mode off for opted-in servers only', async () => {
	const cwd = process.cwd(); const dir = await mkdtemp(join(tmpdir(), 'mcps-opencode-mode-')); process.chdir(dir);
	try {
		const server = { type: 'stdio', command: 'node', args: ['server.js'], env: { EXAMPLE: 'value' }, opencodeCodemode: false };
		await writeFile('opencode.json', JSON.stringify({ mcp: { servers: { keep: { type: 'local', command: ['other'] } } } }));
		await config.write('opencode', 'project', 'test', server);
		const original = await readFile('opencode.json', 'utf8');
		const { servers } = JSON.parse(original).mcp;
		assert.equal(servers.test.codemode, false);
		assert.deepEqual(servers.test.environment, { EXAMPLE: 'value' });
		assert.deepEqual(servers.keep, { type: 'local', command: ['other'] });
		assert.equal((await config.inspect('opencode', 'project', 'test', server)).kind, 'identical');

		const withComment = original.replace(/"codemode": false/, '"codemode": true // keep this');
		await writeFile('opencode.json', withComment);
		assert.equal((await config.inspect('opencode', 'project', 'test', server)).kind, 'update');
		await config.write('opencode', 'project', 'test', server);
		assert.equal(await readFile('opencode.json', 'utf8'), withComment.replace('"codemode": true', '"codemode": false'));

		await config.write('claude-code', 'project', 'test', server);
		assert.equal(Object.hasOwn(JSON.parse(await readFile('.mcp.json', 'utf8')).mcpServers.test, 'codemode'), false);
	} finally { process.chdir(cwd); }
});
