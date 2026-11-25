import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { config } from '../src/adapters.js';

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
