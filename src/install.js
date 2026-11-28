import { validateRemoteUrl } from './discovery.js';
import { normalizeAgent, supportedAgents } from './agents.js';

/** @param {import('./domain/types.js').InputDescriptor} input */
const asSecret = input => ({ ...input, isSecret: true, variables: Object.fromEntries(Object.entries(input.variables || {}).map(([key, value]) => [key, { ...value, isSecret: true }])) });

/** @param {string} label @param {import('./domain/types.js').InputDescriptor} descriptor @param {import('./ports/index.js').UserInteractionPort} interaction @param {boolean} yes @param {boolean} [allowSkip] @returns {Promise<{value: string, secret: boolean} | null>} */
async function resolveValue(label, descriptor, interaction, yes, allowSkip = false) {
	let value = descriptor.value ?? descriptor.default;
	let secret = !!descriptor.isSecret;
	if (value === undefined) {
		if (allowSkip && !descriptor.isRequired && (yes || !interaction.isInteractive())) return null;
		if (yes || !interaction.isInteractive()) throw new Error(`Missing required input: ${label}`);
		const input = descriptor.isSecret ? interaction.inputSecret : interaction.inputValue;
		if (!input) throw new Error(`Missing required input: ${label}`);
		value = await input(label);
		secret = !!descriptor.isSecret;
		if (allowSkip && !descriptor.isRequired && value === '') return null;
	}
	if (typeof value !== 'string' || (!value && descriptor.isRequired) || (descriptor.choices && !descriptor.choices.includes(value)) || (descriptor.format === 'number' && (!value || !Number.isFinite(Number(value)))) || (descriptor.format === 'boolean' && !['true', 'false'].includes(value))) throw new Error(`Invalid input: ${label}`);
	for (const [key, variable] of Object.entries(descriptor.variables || {})) {
		if (!value.includes(`{${key}}`)) continue;
		const result = await resolveValue(key, variable, interaction, yes, allowSkip && !descriptor.isRequired);
		if (result === null) return null;
		value = value.replaceAll(`{${key}}`, result.value); secret ||= result.secret;
	}
	if (/\{[^{}]+\}/.test(value)) throw new Error(`Unresolved input variable: ${label}`);
	return { value, secret };
}

/** @param {import('./domain/types.js').InstallRequest} request @param {import('./ports/index.js').InstallPorts} ports @returns {Promise<import('./domain/types.js').InstallResult>} */
export async function install(request, ports) {
	const { discovery, interaction, runtime, config } = ports;
	const agents = request.agents.map(normalizeAgent);
	if (agents.some(agent => !supportedAgents.includes(agent))) throw new Error('Invalid agent');
	if (Object.keys(request.env).some(key => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key))) throw new Error('Invalid environment key');
	let selected = agents;
	if (!selected.length) {
		const detected = (await runtime.detectAgents(request.scope)).filter(x => supportedAgents.includes(x));
		if (request.yes) selected = detected;
		else if (interaction.isInteractive()) selected = await interaction.chooseAgents(supportedAgents, detected) || [];
		if (!selected.length) throw new Error('No agents selected');
	}
	/** @type {import('./domain/types.js').Candidate} */
	let candidate;
	/** @type {string | undefined} */
	let sourceRepository;
	if (request.command) {
		if (!request.name) throw new Error('--command with a source requires --name; source is ignored');
		candidate = { name: request.name || 'server', source: 'explicit command', evidence: [], requires: [], authoritative: true, pinned: true, server: { type: 'stdio', command: request.command, args: request.args, env: request.env } };
	} else {
		const source = await discovery.resolve(request.source);
		if ('endpoint' in source) {
			if (request.yes && !['http', 'sse'].includes(request.transport || '')) throw new Error('Bare URL with --yes requires --transport http or sse');
			candidate = { name: request.name || new URL(source.endpoint).hostname, source: 'explicit endpoint', evidence: [], requires: [], authoritative: true, pinned: true, server: { type: request.transport === 'sse' ? 'sse' : 'http', url: validateRemoteUrl(source.endpoint).href, headers: {} } };
		}
		else {
			sourceRepository = source.url;
			const manifest = await discovery.readServerManifest(source);
			/** @type {import('./domain/types.js').Candidate[]} */
			let candidates = manifest ? (Array.isArray(manifest) ? manifest : [manifest]) : [];
			if (!candidates.length) candidates = await discovery.findRegistryCandidates(source, request.yes);
			if (!candidates.length) candidates = await discovery.findPackageCandidates(source);
			if (source.ref && source.nonDefaultRef && request.yes) throw new Error('Non-default ref requires interactive confirmation or --command');
			if (source.ref) for (const item of candidates) item.evidence.push(`ref: ${source.ref}@${source.sha?.slice(0, 12) || 'unknown'}; subpath: ${source.subpath || '/'}`);
			if (!candidates.length) {
				if (request.yes || !interaction.isInteractive() || !interaction.inputValue) throw new Error('No server candidate found; provide --command');
				const command = await interaction.inputValue('Server executable');
				if (!command) throw new Error('No server command provided');
				const args = [];
				for (;;) { const arg = await interaction.inputValue('Argument (blank to finish)'); if (!arg) break; args.push(arg); }
				candidates = [{ name: request.name || source.name, source: 'interactive command', evidence: [source.url], requires: [], authoritative: true, pinned: true, server: { type: 'stdio', command, args, env: {} } }];
			}
			if (request.transport) {
				candidates = candidates.filter(x => x.server.type === request.transport);
				if (!candidates.length) throw new Error(`No server candidate supports ${request.transport} transport`);
			}
			const trusted = candidates[0].authoritative || candidates[0].corroborated;
			const stdioCandidates = candidates.filter(x => x.server.type === 'stdio' && (x.authoritative || x.corroborated) && x.pinned);
			const remoteCandidates = candidates.filter(x => x.server.type !== 'stdio');
			if (candidates.length === 1 && trusted && candidates[0].pinned && !source.nonDefaultRef) candidate = candidates[0];
			else if (request.yes && stdioCandidates.length === 1 && remoteCandidates.length > 0 && stdioCandidates.length + remoteCandidates.length === candidates.length) {
				interaction.report('Multiple transports available; selecting stdio package (use --transport http for remote).');
				candidate = stdioCandidates[0];
			} else {
				if (request.yes || !interaction.isInteractive()) throw new Error('Candidate requires interactive confirmation or explicit command');
				const chosen = await interaction.chooseCandidate(candidates);
				if (!chosen) throw new Error('Cancelled');
				candidate = chosen;
			}
		}
	}
	const provenancePackage = candidate.provenancePackage || (candidate.package && candidate.pinned && candidate.package.version ? { registryType: candidate.package.registryType, identifier: candidate.package.identifier, version: candidate.package.version } : undefined);
	if (sourceRepository && provenancePackage && ports.provenance) {
		const result = await ports.provenance(provenancePackage, sourceRepository);
		interaction.report(`Provenance ${result.status}: ${result.detail}${result.status === 'unavailable' || result.status === 'missing' ? '; installation can continue without verified provenance' : ''}`);
		if (result.status === 'invalid') throw new Error(`Invalid package provenance: ${result.detail}`);
	}
	else if (sourceRepository && candidate.package && !candidate.pinned) interaction.report('Provenance unavailable: package version is not pinned; installation can continue without verified provenance');
	if (provenancePackage) interaction.report(`Package: ${provenancePackage.identifier}@${provenancePackage.version} (${provenancePackage.registryType})`);
	if (candidate.corroborated) interaction.report('Using corroborated package metadata; no server.json or mcps.json found.');
	if (candidate.server.type === 'stdio' && candidate.server.opencodeCodemode === false && selected.includes('opencode')) {
		interaction.report('OpenCode: expose this server’s tools directly (codemode: false).');
	}
	if (request.name) candidate = { ...candidate, name: request.name };
	if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(candidate.name)) throw new Error('Invalid server name');
	interaction.report(`Preparing server: ${candidate.name}; source: ${candidate.source}; evidence: ${candidate.evidence.join(', ')}; ${candidate.server.type === 'stdio' ? `${candidate.server.command} ${candidate.server.args.join(' ')}${candidate.package ? ` package: ${candidate.package.spec}` : ''}` : `${candidate.server.type} ${candidate.server.url}`}; scope: ${request.scope}; agents: ${agents.join(', ') || '(to be selected)'}`);
	if (candidate.server.type !== 'stdio' && candidate.pendingUrlVariables?.length) {
		let url = candidate.server.url;
		for (const input of candidate.pendingUrlVariables) {
			const resolved = await resolveValue(input.name, input, interaction, request.yes);
			if (!resolved) throw new Error('Unresolved remote URL variable');
			url = url.replaceAll(`{${input.name}}`, encodeURIComponent(resolved.value));
		}
		if (/\{[^{}]+\}/.test(url)) throw new Error('Unresolved remote URL variable');
		const remote = validateRemoteUrl(url);
		candidate = { ...candidate, server: { ...candidate.server, url: remote.href }, pendingUrlVariables: [] };
		interaction.report(`Resolved remote URL: ${remote.href}`);
	} else if (candidate.server.type !== 'stdio') {
		const remote = validateRemoteUrl(candidate.server.url);
		candidate = { ...candidate, server: { ...candidate.server, url: remote.href } };
	}
	if (candidate.package) {
		if (candidate.server.type !== 'stdio') throw new Error('Package requires stdio transport');
		const pkg = candidate.package; let executable;
		if (candidate.executables?.length === 1) executable = candidate.executables[0];
		else {
			const unscoped = pkg.identifier.split('/').at(-1);
			const matched = candidate.executables?.filter(bin => bin === pkg.identifier || bin === unscoped) || [];
			if (matched.length === 1) executable = matched[0];
			else {
				if (request.yes || !interaction.isInteractive() || !interaction.inputValue) throw new Error('Executable requires selection or an explicit --command');
				executable = await interaction.inputValue(`Executable${candidate.executables?.length ? ` (${candidate.executables.join(', ')})` : ''}`);
			}
		}
		if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(executable || '')) throw new Error('Invalid executable');
		const sensitive = new Set();
		/** @param {import('./domain/types.js').PackageCandidate['runtimeArgs']} items */
		async function expand(items) {
			const result = [];
			for (const item of items) {
				if (typeof item === 'string') { result.push(item); continue; }
				const resolved = await resolveValue(item.label, item.descriptor, interaction, request.yes, true);
				if (resolved === null) continue;
				if (item.flag) result.push(item.flag);
				result.push(resolved);
			}
			return result;
		}
		const expanded = [...(pkg.registryType === 'npm' ? ['-y'] : []), ...await expand(pkg.runtimeArgs), ...(pkg.registryType === 'npm' ? ['--package', pkg.spec, executable] : ['--from', pkg.spec, executable]), ...await expand(pkg.packageArgs)];
		const args = expanded.map((x, i) => { if (typeof x === 'string') return x; if (x.secret) sensitive.add(i); return x.value; });
		candidate = { ...candidate, sensitiveArgs: [...sensitive], server: { ...candidate.server, args } };
	}
	if (candidate.server.type === 'stdio') {
		const dangerous = key => /^(?:HOME|XDG_.*|USERPROFILE|APPDATA|LOCALAPPDATA|TMPDIR|TEMP|TMP|NODE_OPTIONS|NODE_PATH|NODE_EXTRA_CA_CERTS|NODE_TLS_REJECT_UNAUTHORIZED|NODE_REPL.*|COREPACK_.*|NPM_.*|YARN_.*|LD_.*|DYLD_.*|PATH|PYTHON.*|UV_.*|PIP_.*|GO.*|BASH_ENV|ENV|.*_PROXY|SSL_CERT.*|REQUESTS_CA_BUNDLE|CURL_CA_BUNDLE|GIT_.*)$/i.test(key.normalize('NFKC'));
		for (const key of [...Object.keys(candidate.server.env), ...Object.keys(request.env), ...(candidate.pendingEnv || []).map(x => x.name), ...(candidate.requiredEnv || [])]) if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new Error(`Invalid environment key: ${key}`); else if (dangerous(key) && !(request.allowEnv || []).includes(key)) throw new Error(`Dangerous environment variable ${key}; use --allow-env ${key} to permit it`);
		candidate.sensitiveEnv = (candidate.pendingEnv || []).filter(input => input.isSecret && Object.hasOwn(request.env, input.name)).map(input => input.name);
		candidate = { ...candidate, server: { ...candidate.server, args: [...candidate.server.args, ...(request.command ? [] : request.args)], env: { ...candidate.server.env, ...request.env } } };
		if (candidate.server.type !== 'stdio') throw new Error('Invalid stdio server');
		const env = candidate.server.env;
		const optional = (candidate.pendingEnv || []).filter(input => !input.isRequired && input.value === undefined && input.default === undefined && !Object.hasOwn(env, input.name));
		const advanced = optional.length > 0 && !request.yes && interaction.isInteractive() && !!interaction.configureOptional && await interaction.configureOptional(optional.map(input => input.name));
		for (const input of candidate.pendingEnv || []) if (!Object.hasOwn(env, input.name)) {
			if (optional.includes(input) && !advanced) continue;
			const resolved = await resolveValue(input.name, input, interaction, request.yes, true);
			if (resolved?.secret) candidate.sensitiveEnv?.push(input.name);
			if (resolved !== null) Object.defineProperty(env, input.name, { value: resolved.value, writable: true, enumerable: true, configurable: true });
		}
		for (const key of candidate.requiredEnv || []) if (!Object.hasOwn(env, key)) {
			if (request.yes || !interaction.isInteractive() || !interaction.inputSecret) throw new Error(`Missing required environment variable: ${key}`);
			const value = await interaction.inputSecret(`Environment ${key}`); candidate.sensitiveEnv?.push(key); if (!value) throw new Error(`Missing required environment variable: ${key}`); Object.defineProperty(env, key, { value, writable: true, enumerable: true, configurable: true });
		}
	}
	else {
	candidate.sensitiveHeaders = [];
	for (const input of candidate.pendingHeaders || []) if (!Object.hasOwn(candidate.server.headers, input.name)) {
		const resolved = await resolveValue(input.name, asSecret(input), interaction, request.yes, true);
		if (resolved?.secret) candidate.sensitiveHeaders?.push(input.name);
		if (resolved !== null) Object.defineProperty(candidate.server.headers, input.name, { value: resolved.value, writable: true, enumerable: true, configurable: true });
	}
	for (const key of candidate.requiredHeaders || []) if (!Object.hasOwn(candidate.server.headers, key)) {
		if (request.yes || !interaction.isInteractive() || !interaction.inputSecret) throw new Error(`Missing required header: ${key}`);
		const value = await interaction.inputSecret(`Header ${key}`); candidate.sensitiveHeaders?.push(key); if (!value) throw new Error(`Missing required header: ${key}`); Object.defineProperty(candidate.server.headers, key, { value, writable: true, enumerable: true, configurable: true });
	}
	}
	const launch = candidate.server.type === 'stdio' ? candidate.server.command : null;
	if (launch && !await runtime.hasExecutable(launch)) throw new Error(`Missing launch runtime: ${launch}`);
	for (const executable of candidate.requires) if (!await runtime.hasExecutable(executable)) interaction.report(`Missing prerequisite: ${executable}`);
	const summary = candidate.server.type === 'stdio' ? `${candidate.server.command} ${candidate.server.args.map((arg, i) => candidate.sensitiveArgs?.includes(i) ? '[redacted]' : arg).join(' ')}; environment: ${JSON.stringify(Object.fromEntries(Object.entries(candidate.server.env).map(([key, value]) => [key, candidate.sensitiveEnv?.includes(key) ? '[redacted]' : value])))}` : `${candidate.server.type} ${new URL(candidate.server.url).href}; headers: ${JSON.stringify(Object.fromEntries(Object.entries(candidate.server.headers).map(([key, value]) => [key, candidate.sensitiveHeaders?.includes(key) ? '[redacted]' : value])))}`;
	interaction.report(`Server: ${candidate.name}; source: ${candidate.source}; evidence: ${candidate.evidence.join(', ')}; ${summary}; agents: ${selected.join(', ')}; scope: ${request.scope}`);
	if (!request.yes && (!interaction.isInteractive() || !await interaction.confirmPreview(candidate, selected, request.scope))) throw new Error('Cancelled or confirmation required');
	/** @type {import('./domain/types.js').TargetResult[]} */
	const targets = [];
	for (const agent of [...new Set(selected)]) {
		try {
			let name = candidate.name;
			let existing = await config.inspect(agent, request.scope, name, candidate.server);
			if (existing.kind === 'absent' && existing.duplicates?.length && !request.yes && interaction.isInteractive() && interaction.chooseDuplicate) {
				const duplicate = existing.duplicates[0];
				const choice = await interaction.chooseDuplicate(agent, duplicate.name, duplicate.launch);
				if (choice === 'reuse') { targets.push({ agent, status: 'unchanged', message: `Reused ${duplicate.name}`, path: existing.path }); continue; }
				if (choice === 'replace') { name = duplicate.name; existing = await config.inspect(agent, request.scope, name, candidate.server); }
				else if (choice !== 'both') { targets.push({ agent, status: 'skipped', message: 'Duplicate requires a choice', path: existing.path }); continue; }
			}

			const secret = !!(candidate.sensitiveArgs?.length || candidate.sensitiveEnv?.length || candidate.sensitiveHeaders?.length);
			if (existing.kind === 'identical') { if (secret) { const warning = await config.protect?.(agent, request.scope); if (typeof warning === 'string') interaction.report(warning); } targets.push({ agent, status: 'unchanged', path: existing.path }); continue; }
			if (existing.kind === 'conflict' && name === candidate.name && !request.overwrite && (request.yes || !interaction.isInteractive() || !await interaction.confirmOverwrite(agent, candidate.name))) { targets.push({ agent, status: 'skipped', message: 'Existing entry differs', path: existing.path }); continue; }
			const warning = await config.write(agent, request.scope, name, candidate.server, secret);
			if (typeof warning === 'string') interaction.report(warning);
			targets.push({ agent, status: 'written', path: existing.path });
		} catch (error) { targets.push({ agent, status: 'failed', message: error instanceof Error ? error.message : 'Unable to safely update configuration' }); }
	}
	return { targets, package: provenancePackage, scope: request.scope, success: targets.every(x => x.status === 'written' || x.status === 'unchanged') };
}
