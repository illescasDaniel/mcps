import { access, readFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { delimiter, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { agents, detectGlobalAgents, detectProjectAgents, listInstalledServers, upsertServer } from 'add-mcp';
import TOML from '@iarna/toml';
import { parse as parseJsonc } from 'jsonc-parser';

/** @param {import('./domain/types.js').Server} server */
function canonical(server) {
	return server.type === 'stdio' ? { command: server.command, args: server.args, env: server.env } : { type: server.type, url: server.url, headers: server.headers };
}

/** @satisfies {import('./ports/index.js').RuntimePort} */
export const runtime = {
	detectAgents: async scope => {
		const detected = scope === 'global' ? await detectGlobalAgents() : detectProjectAgents();
		/** @type {import('./domain/types.js').Agent[]} */
		const supported = ['codex', 'claude-code', 'opencode', 'cursor', 'gemini-cli'];
		return supported.filter(agent => detected.includes(agent));
	},
	hasExecutable: async name => {
		for (const path of (process.env.PATH || '').split(delimiter)) {
			try { await access(name.includes('/') ? name : join(path, name), constants.X_OK); return true; } catch { /* try next */ }
		}
		return false;
	}
};

/** @satisfies {import('./ports/index.js').ClientConfigPort} */
export const config = {
	async inspect(agent, scope, name, server) {
		const [entry] = await listInstalledServers({ agents: [agent], global: scope === 'global' });
		if (!entry || entry.error) throw new Error('Cannot read agent configuration');
		try {
			const raw = await readFile(entry.configPath, 'utf8');
			let parsed;
			if (agents[agent].format === 'toml') parsed = TOML.parse(raw);
			else {
				/** @type {import('jsonc-parser').ParseError[]} */
				const errors = [];
				parsed = parseJsonc(raw, errors, { allowTrailingComma: true }); if (errors.length || !parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid JSON configuration');
			}
			const key = scope === 'project' ? agents[agent].localConfigKey || agents[agent].configKey : agents[agent].configKey;
			let cursor = parsed;
			for (const segment of key.split('.')) {
				if (!(segment in cursor)) break;
				cursor = cursor[segment];
				if (!cursor || typeof cursor !== 'object' || Array.isArray(cursor)) throw new Error('Invalid server container');
			}
		} catch (error) { if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') throw new Error('Cannot safely parse agent configuration'); }
		const existing = entry.servers.find(x => x.serverName === name);
		if (!existing) return { kind: 'absent' };
		const expected = agents[agent].transformConfig(name, canonical(server), { local: scope === 'project', configKey: existing.configKey });
		return isDeepStrictEqual(existing.config, expected) ? { kind: 'identical' } : { kind: 'conflict', server };
	},
	async write(agent, scope, name, server) {
		if (!agents[agent].supportedTransports.includes(server.type)) throw new Error('Unsupported transport');
		if (['__proto__', 'prototype', 'constructor'].includes(name) || Object.keys(server.type === 'stdio' ? server.env : server.headers).some(key => key === '__proto__')) throw new Error('Unsupported configuration key');
		const result = upsertServer(agent, name, canonical(server), { local: scope === 'project' });
		if (!result.success || result.droppedFields?.length) throw new Error('Configuration write failed');
	}
};
