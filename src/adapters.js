import { access, chmod, lstat, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { constants } from 'node:fs';
import { delimiter, join, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { agents, detectGlobalAgents, detectProjectAgents, listInstalledServers, removeServer, upsertServer } from 'add-mcp';
import TOML from '@iarna/toml';
import { parse as parseJsonc, createScanner, SyntaxKind, modify, applyEdits } from 'jsonc-parser';
import { supportedAgents } from './agents.js';

/** @param {import('./domain/types.js').Server} server */
function canonical(server) {
	return server.type === 'stdio' ? { command: server.command, args: server.args, env: server.env } : { type: server.type, url: server.url, headers: server.headers };
}

/** Compare launch commands without environment values; package versions do not change identity. */
function launchIdentity(server) {
	const command = Array.isArray(server.command) ? server.command[0] : server.command;
	const args = Array.isArray(server.command) ? server.command.slice(1) : (server.args || []);
	if (typeof command !== 'string' || !Array.isArray(args) || !args.every(x => typeof x === 'string')) return null;
	const base = command.split(/[\\/]/).at(-1);
	if (base === 'npx' || base === 'uvx') {
		const parts = args.filter(x => x !== '-y' && x !== '--yes');
		return JSON.stringify([base, ...parts.map(x => x.replace(/(@|==)\d[\w.+-]*$/, ''))]);
	}
	return JSON.stringify([command, ...args]);
}

/** @satisfies {import('./ports/index.js').RuntimePort} */
export const runtime = {
	detectAgents: async scope => {
		const detected = scope === 'global' ? await detectGlobalAgents() : detectProjectAgents();
		return supportedAgents.filter(agent => detected.includes(agent));
	},
	hasExecutable: async name => {
		for (const path of (process.env.PATH || '').split(delimiter)) {
			try { await access(name.includes('/') ? name : join(path, name), constants.X_OK); return true; } catch { /* try next */ }
		}
		return false;
	}
};

/** @param {string} path */
async function refuseSymlinks(path) {
	const root = resolve(process.cwd());
	const rel = relative(root, resolve(path));
	if (rel.startsWith(`..${sep}`) || rel === '..') throw new Error('Project configuration path escapes cwd');
	let current = root;
	for (const part of rel.split(sep).filter(Boolean)) {
		current = join(current, part);
		try { if ((await lstat(current)).isSymbolicLink()) throw new Error(`Refusing symlink in project configuration path: ${current}`); }
		catch (error) { if (error instanceof Error && 'code' in error && error.code === 'ENOENT') continue; throw error; }
	}
}

/** Resolve the same destination add-mcp selects, rejecting dangling candidate links too. */
async function guardConfig(agent, scope) {
	const local = scope === 'project';
	const definition = agents[agent];
	const cwd = process.cwd();
	if (local && agent === 'opencode') {
		for (const path of ['opencode.jsonc', 'opencode.json', '.opencode/opencode.jsonc', '.opencode/opencode.json']) await refuseSymlinks(join(cwd, path));
	}
	const path = definition.resolveConfigPath ? definition.resolveConfigPath(definition, { local, cwd }) : local ? join(cwd, definition.localConfigPath || definition.configPath) : definition.configPath;
	if (local) await refuseSymlinks(path);
	else {
		try { if ((await lstat(path)).isSymbolicLink()) throw new Error(`Refusing symlinked configuration: ${path}`); }
		catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error; }
	}
}

/** add-mcp reserializes TOML, so refuse edits that might discard comments. */
async function guardTomlComments(agent, scope) {
	if (!['toml', 'json'].includes(agents[agent].format)) return;
	const [entry] = await listInstalledServers({ agents: [agent], global: scope === 'global' });
	if (!entry?.configPath) throw new Error('Cannot locate agent configuration');
	try {
		const raw = await readFile(entry.configPath, 'utf8');
		if (agents[agent].format === 'toml' && raw.includes('#')) throw new Error('Cannot safely edit TOML containing #; edit the configuration manually to preserve comments');
		if (agents[agent].format === 'json') {
			const scanner = createScanner(raw); let token;
			while ((token = scanner.scan()) !== SyntaxKind.EOF) if (token === SyntaxKind.LineCommentTrivia || token === SyntaxKind.BlockCommentTrivia) throw new Error('Cannot safely edit JSON with comments; edit the configuration manually to preserve comments');
		}
	} catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error; }
}

function openCodeEntryPath(document, name) {
	const native = document?.mcp?.servers;
	return native && Object.hasOwn(native, name) ? ['mcp', 'servers', name] : ['mcp', name];
}

async function disableOpenCodeCodeMode(path, name) {
	const original = await readFile(path, 'utf8');
	/** @type {import('jsonc-parser').ParseError[]} */
	const errors = [];
	const document = parseJsonc(original, errors, { allowTrailingComma: true });
	const entryPath = openCodeEntryPath(document, name);
	const entry = entryPath.reduce((value, key) => value?.[key], document);
	if (errors.length || !entry || !['local', 'remote'].includes(entry.type)) throw new Error('Cannot locate the installed OpenCode server entry');
	const edits = modify(original, [...entryPath, 'codemode'], false, {
		formattingOptions: { insertSpaces: true, tabSize: 2, eol: original.includes('\r\n') ? '\r\n' : '\n' },
	});
	if (!edits.length) return;
	const file = await lstat(path);
	if (!file.isFile()) throw new Error('Cannot safely edit the OpenCode configuration');
	const temporary = `${path}.${randomUUID()}.tmp`;
	await writeFile(temporary, applyEdits(original, edits), { flag: 'wx', mode: file.mode & 0o777 });
	try {
		if (await readFile(path, 'utf8') !== original) throw new Error('OpenCode configuration changed during installation');
		await rename(temporary, path);
	} catch (error) {
		await unlink(temporary);
		throw error;
	}
}

/** @satisfies {import('./ports/index.js').ClientConfigPort} */
export const config = {
	async remove(agent, scope, name) {
		if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(name) || ['__proto__', 'prototype', 'constructor'].includes(name)) throw new Error('Invalid server name');
		// Inspect first: add-mcp's readers can otherwise treat malformed config as empty.
		const existing = await config.inspect(agent, scope, name, { type: 'stdio', command: '', args: [], env: {} });
		if (existing.kind === 'absent') return false;
		await guardConfig(agent, scope);
		await guardTomlComments(agent, scope);
		const result = removeServer(agent, name, { local: scope === 'project' });
		if (!result.success) throw new Error(result.error || 'Configuration removal failed');
		return result.removed;
	},
	async inspect(agent, scope, name, server) {
		await guardConfig(agent, scope);
		const [entry] = await listInstalledServers({ agents: [agent], global: scope === 'global' });
		if (!entry || entry.error || !entry.configPath) throw new Error('Cannot read agent configuration');
		const local = scope === 'project';
		let raw;
		try { raw = await readFile(entry.configPath, 'utf8'); }
		catch (error) { if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return { kind: 'absent', path: entry.configPath, duplicates: [] }; throw new Error('Cannot safely parse agent configuration'); }
		let parsed;
		try {
			if (agents[agent].format === 'toml') parsed = TOML.parse(raw);
			else {
				/** @type {import('jsonc-parser').ParseError[]} */
				const errors = [];
				parsed = parseJsonc(raw, errors, { allowTrailingComma: true }); if (errors.length || !parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid JSON configuration');
			}
		} catch { throw new Error('Cannot safely parse agent configuration'); }
		let key = local ? agents[agent].localConfigKey || agents[agent].configKey : agents[agent].configKey;
		if (agent === 'opencode') {
			let native = parsed;
			for (const segment of key.split('.')) { if (!native || typeof native !== 'object' || !(segment in native)) { native = null; break; } native = native[segment]; }
			if (native && typeof native === 'object' && !Array.isArray(native) && typeof native.servers === 'object' && native.servers !== null && !Array.isArray(native.servers) && Object.hasOwn(native.servers, name)) key = `${key}.servers`;
		}
		let cursor = parsed;
		for (const segment of key.split('.')) {
			if (!(segment in cursor)) return { kind: 'absent', path: entry.configPath, duplicates: [] };
			cursor = cursor[segment];
			if (!cursor || typeof cursor !== 'object' || Array.isArray(cursor)) throw new Error('Invalid server container');
		}
		const existing = Object.hasOwn(cursor, name) ? cursor[name] : null;
		if (!existing) {
			const identity = server.type === 'stdio' ? launchIdentity(server) : null;
			const duplicates = identity ? Object.entries(cursor).flatMap(([otherName, value]) => value && typeof value === 'object' && !Array.isArray(value) && launchIdentity(value) === identity ? [{ name: otherName, launch: identity }] : []) : [];
			return { kind: 'absent', path: entry.configPath, duplicates };
		}
		if (typeof existing !== 'object' || Array.isArray(existing)) throw new Error('Invalid server container');
		const expected = agents[agent].transformConfig(name, canonical(server), { local, configKey: key });
		if (agent === 'opencode' && server.type === 'stdio' && server.opencodeCodemode === false) {
			const { codemode, ...launch } = existing;
			if (isDeepStrictEqual(launch, expected)) return { kind: codemode === false ? 'identical' : 'update', path: entry.configPath };
		}
		return isDeepStrictEqual(existing, expected) ? { kind: 'identical', path: entry.configPath } : { kind: 'conflict', server, path: entry.configPath };
	},
	async protect(agent, scope) {
		await guardConfig(agent, scope);
		const [entry] = await listInstalledServers({ agents: [agent], global: scope === 'global' });
		if (!entry?.configPath) throw new Error('Cannot locate configuration to protect secrets');
		try { await chmod(entry.configPath, 0o600); } catch (error) { throw new Error(`Cannot restrict permissions on ${entry.configPath}`, { cause: error }); }
		if (scope === 'project') {
			try { await promisify(execFile)('git', ['check-ignore', '-q', '--', entry.configPath]); }
			catch { return `Warning: secret-containing configuration may not be git-ignored: ${entry.configPath}`; }
		}
	},
	async write(agent, scope, name, server, secret = false) {
		await guardConfig(agent, scope);
		const directOpenCodeTools = agent === 'opencode' && server.type === 'stdio' && server.opencodeCodemode === false;
		if (directOpenCodeTools) {
			const existing = await config.inspect(agent, scope, name, server);
			if (existing.kind === 'update' && existing.path) {
				if (secret) await chmod(existing.path, 0o600);
				await disableOpenCodeCodeMode(existing.path, name);
				if (secret) return config.protect(agent, scope);
				return;
			}
		}
		await guardTomlComments(agent, scope);
		if (!agents[agent].supportedTransports.includes(server.type)) throw new Error('Unsupported transport');
		if (['__proto__', 'prototype', 'constructor'].includes(name) || Object.keys(server.type === 'stdio' ? server.env : server.headers).some(key => key === '__proto__')) throw new Error('Unsupported configuration key');
		let path = null;
		if (secret) {
			// Close the exposure window: restrict an existing file before the secret lands in it, and create new files owner-only.
			const [entry] = await listInstalledServers({ agents: [agent], global: scope === 'global' });
			path = entry?.configPath || null;
			if (!path) throw new Error('Cannot locate configuration to protect secrets');
			try { await chmod(path, 0o600); } catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw new Error(`Cannot restrict permissions on ${path}`, { cause: error }); }
		}
		const previousMask = secret ? process.umask(0o077) : null;
		let result;
		try { result = upsertServer(agent, name, canonical(server), { local: scope === 'project' }); }
		finally { if (previousMask !== null) process.umask(previousMask); }
		if (!result.success || result.droppedFields?.length) throw new Error('Configuration write failed');
		if (directOpenCodeTools) await disableOpenCodeCodeMode(result.path, name);
		if (secret) return config.protect(agent, scope);
	}
};
