import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeAgent, supportedAgents } from '../src/agents.js';

test('given agent aliases, when normalized, then canonical names are returned', () => {
	assert.equal(normalizeAgent('claude'), 'claude-code');
	assert.equal(normalizeAgent('gemini'), 'gemini-cli');
	assert.equal(normalizeAgent('codex'), 'codex');
	assert.equal(normalizeAgent('unknown'), 'unknown');
	assert.deepEqual(supportedAgents, ['codex', 'claude-code', 'opencode', 'cursor', 'gemini-cli']);
});
