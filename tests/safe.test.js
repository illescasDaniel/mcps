import { test } from 'node:test';
import assert from 'node:assert/strict';
import { safe } from '../src/safe.js';

test('terminal controls and invisible text are displayed as escapes', () => {
	assert.equal(safe('x\x1b\x9b\u202e\u200b\u2066\x7f'), 'x\\x1b\\x9b\\u202e\\u200b\\u2066\\x7f');
});
