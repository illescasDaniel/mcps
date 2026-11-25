import TOML from '@iarna/toml';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Ajv = /** @type {any} */ (require('ajv'));
const addFormats = /** @type {any} */ (require('ajv-formats'));

const schema = JSON.parse(readFileSync(new URL('../schemas/server-2025-12-11.json', import.meta.url), 'utf8'));
const ajv = new Ajv({ strict: false }); addFormats(ajv);
const validateServer = ajv.compile(schema);
const supportedSchema = 'https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json';
const inputFields = ['name', 'type', 'valueHint', 'value', 'variables', 'description', 'isRequired', 'isSecret', 'default', 'choices', 'format', 'placeholder', 'isRepeated'];
function checkInput(input) {
	if (Object.keys(input).some(key => !inputFields.includes(key)) || input.isRepeated) throw new Error('Unsupported input metadata');
	for (const [name, variable] of Object.entries(input.variables || {})) {
		if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || Object.keys(variable).some(key => !inputFields.includes(key)) || variable.variables) throw new Error('Unsupported variable metadata');
	}
}

const limit = 2 * 1024 * 1024;

/** @param {string} url @param {boolean} [optional] @param {Record<string, string>} [headers] @returns {Promise<string | null>} */
export async function fetchText(url, optional = false, headers = {}) {
	const start = new URL(url); let current = start; let response;
	for (let redirects = 0; ; redirects++) {
		response = await fetch(current, { signal: AbortSignal.timeout(10000), redirect: 'manual', headers: { accept: 'application/json, text/plain, */*', ...headers } });
		if (![301, 302, 303, 307, 308].includes(response.status)) break;
		if (redirects >= 5) throw new Error('Metadata redirect limit exceeded');
		const location = response.headers.get('location');
		if (!location) throw new Error('Metadata redirect has no location');
		const next = new URL(location, current);
		if (next.protocol !== 'https:' || next.hostname !== start.hostname || next.username || next.password) throw new Error('Unsafe metadata redirect');
		current = next;
	}
	if (optional && response.status === 404) return null;
	if (!response.ok) {
		if ((response.status === 403 || response.status === 429) && response.headers.get('x-ratelimit-remaining') === '0') {
			const reset = Number(response.headers.get('x-ratelimit-reset'));
			const when = Number.isFinite(reset) && reset > 0 ? `; retry after ${new Date(reset * 1000).toISOString()}` : '';
			throw new Error(`GitHub API rate limit exceeded${when}; set GITHUB_TOKEN`);
		}
		throw new Error(`Metadata request failed (${response.status})`);
	}
	if (Number(response.headers.get('content-length')) > limit) throw new Error('Metadata exceeds size limit');
	const chunks = []; let length = 0;
	if (!response.body) throw new Error('Metadata response has no body');
	for await (const chunk of response.body) { length += chunk.length; if (length > limit) throw new Error('Metadata exceeds size limit'); chunks.push(chunk); }
	return Buffer.concat(chunks).toString('utf8');
}

/** @param {string} url @param {boolean} [optional] @param {Record<string, string>} [headers] @returns {Promise<any>} */
export async function fetchJson(url, optional = false, headers = {}) {
	const text = await fetchText(url, optional, headers);
	return text === null ? null : JSON.parse(text);
}

/** @returns {Record<string, string>} */
function githubHeaders() {
	const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
	return token ? { authorization: `Bearer ${token}` } : {};
}

export function repository(source) {
	let match = /^([\w.-]+)\/([\w.-]+)$/.exec(source);
	if (!match) {
		let url; try { url = new URL(source); } catch { throw new Error('Invalid source'); }
		if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('Invalid URL');
		if (url.hostname !== 'github.com') return { endpoint: url.href };
		if (url.protocol !== 'https:') throw new Error('GitHub repository URLs must use HTTPS');
		match = /^\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(url.pathname);
		if (!match || url.search || url.hash) throw new Error('Invalid repository URL');
	}
	if (['.', '..'].includes(match[1]) || ['.', '..'].includes(match[2])) throw new Error('Invalid repository');
	return { owner: match[1], name: match[2], url: `https://github.com/${match[1]}/${match[2]}` };
}

/** @returns {import('./domain/types.js').Candidate} */
export function goCandidate(manifest, moduleName, repo) {
	if (!manifest || manifest.version !== 1 || !manifest.go || Object.keys(manifest).sort().join(',') !== 'go,version') throw new Error('Invalid mcps.json');
	const go = manifest.go;
	if (Object.keys(go).sort().join(',') !== 'package,requires,version' || typeof moduleName !== 'string' || typeof go.package !== 'string' || !(go.package === moduleName || go.package.startsWith(`${moduleName}/`)) || !/^[A-Za-z0-9][A-Za-z0-9._~+\/-]*$/.test(go.package) || go.package.split('/').some(x => !x || x === '..' || x === '.' || x.startsWith('-')) || !(go.version === 'latest' || /^v\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/.test(go.version)) || !Array.isArray(go.requires) || !go.requires.every(x => typeof x === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.+-]*$/.test(x))) throw new Error('Invalid Go metadata');
	return { name: repo.name, source: 'mcps.json', evidence: [repo.url], requires: go.requires, authoritative: true, pinned: true, server: { type: 'stdio', command: 'go', args: ['run', `${go.package}@${go.version}`], env: {} } };
}

/** @param {any} doc @param {string} source @returns {import('./domain/types.js').Candidate[]} */
export function serverCandidates(doc, source) {
	if (!doc || typeof doc !== 'object' || (doc.$schema && doc.$schema !== supportedSchema) || !validateServer(doc)) throw new Error('Invalid or unsupported server.json schema');
	if (Object.keys(doc).some(key => !['$schema', '_meta', 'description', 'icons', 'name', 'packages', 'remotes', 'repository', 'title', 'version', 'websiteUrl'].includes(key))) throw new Error('Unsupported server metadata field');
	/** @type {import('./domain/types.js').Candidate[]} */
	const result = [];
	if ((doc.packages !== undefined && !Array.isArray(doc.packages)) || (doc.remotes !== undefined && !Array.isArray(doc.remotes))) throw new Error('Invalid server metadata');
	for (const pkg of doc.packages || []) {
		if (!['npm', 'pypi'].includes(pkg.registryType) || pkg.transport?.type !== 'stdio' || typeof pkg.identifier !== 'string' || !pkg.identifier) throw new Error('Unsupported or incomplete package metadata');
		if (Object.keys(pkg.transport).some(key => key !== 'type')) throw new Error('Unsupported transport metadata');
		if (Object.keys(pkg).some(key => !['registryType', 'identifier', 'version', 'transport', 'runtimeHint', 'runtimeArguments', 'packageArguments', 'environmentVariables', 'registryBaseUrl', 'fileSha256'].includes(key))) throw new Error('Unsupported package metadata field');
		if (!(pkg.registryType === 'npm' ? /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(pkg.identifier) : /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(pkg.identifier)) || (pkg.version !== undefined && !/^[A-Za-z0-9][A-Za-z0-9.+_-]*$/.test(pkg.version)) || (pkg.runtimeHint && pkg.runtimeHint !== (pkg.registryType === 'npm' ? 'npx' : 'uvx')) || (pkg.registryBaseUrl && pkg.registryBaseUrl.replace(/\/$/, '') !== (pkg.registryType === 'npm' ? 'https://registry.npmjs.org' : 'https://pypi.org')) || pkg.fileSha256) throw new Error('Unsupported or invalid package metadata');
		const inputs = [];
		const args = (values = []) => values.flatMap(x => {
			checkInput(x);
			if (x.type === 'named' && !/^--?[A-Za-z0-9][A-Za-z0-9-]*$/.test(x.name)) throw new Error('Unsupported argument metadata');
			const token = { label: x.name || x.valueHint || 'argument', descriptor: x };
			inputs.push(token);
			return x.type === 'named' ? [x.name, token] : [token];
		});
		const env = Object.create(null); const requiredEnv = []; const pendingEnv = [];
		for (const value of pkg.environmentVariables || []) { checkInput(value); if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(value.name || '')) throw new Error('Invalid environment metadata'); if (typeof value.value === 'string' && !/[{}]/.test(value.value)) env[value.name] = value.value; else { pendingEnv.push(value); if (value.isRequired) requiredEnv.push(value.name); } }
		const pinned = typeof pkg.version === 'string' && !!pkg.version && pkg.version !== 'latest';
		const spec = pkg.identifier + (pinned ? (pkg.registryType === 'npm' ? '@' : '==') + pkg.version : '');
		const runtimeArgs = args(pkg.runtimeArguments); const packageArgs = args(pkg.packageArguments);
		result.push({ name: doc.name.split('/').at(-1), source, evidence: [], requires: [], requiredEnv, pendingEnv, authoritative: true, pinned, package: { registryType: pkg.registryType, identifier: pkg.identifier, version: pkg.version, spec, runtimeArgs, packageArgs }, server: { type: 'stdio', command: pkg.registryType === 'npm' ? 'npx' : 'uvx', args: [], env } });
	}
	for (const remote of doc.remotes || []) {
		if (!['streamable-http', 'sse'].includes(remote.type) || typeof remote.url !== 'string' || !/^https?:\/\//.test(remote.url) || /[{}]/.test(remote.url)) throw new Error('Unsupported or incomplete remote metadata');
		if (Object.keys(remote).some(key => !['type', 'url', 'headers'].includes(key))) throw new Error('Unsupported remote metadata field');
		const url = new URL(remote.url); if (url.username || url.password) throw new Error('URL credentials are not supported');
		const headers = Object.create(null); const requiredHeaders = []; const pendingHeaders = [];
		for (const header of remote.headers || []) { checkInput(header); if (!/^[!#$%&'*+.^_`|~\w-]+$/.test(header.name || '')) throw new Error('Invalid header metadata'); if (typeof header.value === 'string' && !/[{}]/.test(header.value)) headers[header.name] = header.value; else { pendingHeaders.push(header); if (header.isRequired) requiredHeaders.push(header.name); } }
		result.push({ name: doc.name.split('/').at(-1), source, evidence: [], requires: [], requiredHeaders, pendingHeaders, authoritative: true, pinned: true, server: { type: remote.type === 'sse' ? 'sse' : 'http', url: remote.url, headers } });
	}
	if (!result.length) throw new Error('No supported server in metadata');
	return result;
}

/** @param {(message: string) => void} [report] @returns {import('./ports/index.js').DiscoveryPort} */
export function createDiscovery(report = () => {}) {
	async function enrich(candidates, repo) {
		for (const candidate of candidates) {
			candidate.evidence = [repo.url, candidate.source];
			const pkg = candidate.package; if (!pkg) continue;
			if (pkg.registryType === 'npm' && pkg.version) {
				const data = await fetchJson(`https://registry.npmjs.org/${encodeURIComponent(pkg.identifier)}/${encodeURIComponent(pkg.version)}`, true);
				const bins = typeof data?.bin === 'string' ? [pkg.identifier.split('/').at(-1)] : Object.keys(data?.bin || {});
				candidate.executables = bins.filter(bin => /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(bin));
			} else if (pkg.registryType === 'pypi') {
				const raw = await file(repo, 'pyproject.toml');
				if (raw) { const project = /** @type {any} */ (TOML.parse(raw).project); if (project?.name?.toLowerCase() === pkg.identifier.toLowerCase()) candidate.executables = Object.keys(project.scripts || {}).filter(bin => /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(bin)); }
			}
		}
		return candidates;
	}
	async function file(repo, path) {
		return fetchText(`https://raw.githubusercontent.com/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/HEAD/${path}`, true);
	}
	return {
		resolve: async source => repository(source),
		readServerManifest: async repo => { const raw = await file(repo, 'server.json'); return raw === null ? null : enrich(serverCandidates(JSON.parse(raw), 'server.json'), repo); },
		findRegistryCandidates: async repo => {
			let cursor; let count = 0; const found = [];
			try {
				do {
					const query = new URLSearchParams({ search: repo.name, version: 'latest', limit: '100' }); if (cursor) query.set('cursor', cursor);
					const data = await fetchJson(`https://registry.modelcontextprotocol.io/v0.1/servers?${query}`);
					for (const item of data.servers || []) { if (++count > 100) throw new Error('Registry search limit reached'); const server = item.server; if (server?.repository?.url?.replace(/(?:\.git)?\/$|\.git$/g, '').toLowerCase() === repo.url.toLowerCase() && item._meta?.['io.modelcontextprotocol.registry/official']?.status === 'active') found.push(...serverCandidates(server, 'MCP registry')); }
					cursor = data.metadata?.nextCursor;
					if (cursor && count >= 100) throw new Error('Registry search limit reached');
				} while (cursor);
			} catch (error) { report(`Registry search unavailable or incomplete: ${error instanceof Error ? error.message : 'unknown error'}`); return []; }
			if (!found.length) report('No exact active registry match found');
			return enrich(found, repo);
		},
		findPackageCandidates: async repo => {
			const [manifest, mod, nodeFile, pythonFile] = await Promise.all([file(repo, 'mcps.json'), file(repo, 'go.mod'), file(repo, 'package.json'), file(repo, 'pyproject.toml')]);
			if (manifest) { const moduleName = /^module\s+(\S+)/m.exec(mod || '')?.[1]; return [goCandidate(JSON.parse(manifest), moduleName, repo)]; }
			/** @type {import('./domain/types.js').Candidate[]} */
			const candidates = [];
			const sameRepo = url => typeof url === 'string' && url.replace(/^git\+/, '').replace(/(?:\.git)?\/$|\.git$/g, '').toLowerCase() === repo.url.toLowerCase();
			if (nodeFile) {
				const pkg = JSON.parse(nodeFile);
				if (typeof pkg.name === 'string' && /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(pkg.name) && pkg.bin) {
					const published = await fetchJson(`https://registry.npmjs.org/${encodeURIComponent(pkg.name)}`, true);
					const latest = published?.['dist-tags']?.latest; const data = published?.versions?.[latest];
					if (data && /^[0-9][A-Za-z0-9.+_-]*$/.test(latest || '') && sameRepo(typeof data.repository === 'string' ? data.repository : data.repository?.url)) {
						const bins = typeof data.bin === 'string' ? [pkg.name.split('/').at(-1)] : Object.keys(data.bin || {});
						const corroborated = bins.length === 1;
						for (const bin of bins) if (/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(bin)) candidates.push({ name: bin, source: 'npm package metadata', evidence: [repo.url], requires: [], authoritative: false, corroborated, pinned: true, server: { type: 'stdio', command: 'npx', args: ['-y', '--package', `${pkg.name}@${latest}`, bin], env: {} } });
					} else report('npm package missing or repository does not match');
				}
			}
			if (pythonFile) {
				const project = /** @type {any} */ (TOML.parse(pythonFile).project);
				if (typeof project?.name === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(project.name) && project.scripts) {
					const published = await fetchJson(`https://pypi.org/pypi/${encodeURIComponent(project.name)}/json`, true);
					const urls = Object.values(published?.info?.project_urls || {});
					if (/^[0-9][A-Za-z0-9.+_-]*$/.test(published?.info?.version || '') && urls.some(sameRepo)) {
						const scripts = Object.keys(project.scripts);
						const corroborated = scripts.length === 1;
						for (const bin of scripts) if (/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(bin)) candidates.push({ name: bin, source: 'PyPI package metadata', evidence: [repo.url], requires: [], authoritative: false, corroborated, pinned: true, server: { type: 'stdio', command: 'uvx', args: ['--from', `${project.name}==${published.info.version}`, bin], env: {} } });
					} else report('PyPI package missing or repository does not match');
				}
			}
			if (mod) {
				const moduleName = /^module\s+(\S+)/m.exec(mod)?.[1];
				const entries = await fetchJson(`https://api.github.com/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/contents/cmd`, true, githubHeaders());
				if (Array.isArray(entries)) for (const entry of entries.slice(0, 100)) if (entry.type === 'dir' && /^[A-Za-z0-9][\w.-]*$/.test(entry.name) && moduleName && /^[A-Za-z0-9][A-Za-z0-9._~+\/-]*$/.test(moduleName) && !moduleName.split('/').some(x => x === '..' || x === '.')) candidates.push({ name: entry.name, source: 'Go cmd directory', evidence: [repo.url], requires: ['go'], authoritative: false, pinned: false, server: { type: 'stdio', command: 'go', args: ['run', `${moduleName}/cmd/${entry.name}@latest`], env: {} } });
				if (Array.isArray(entries) && entries.length > 100) report('Go candidate limit reached');
			}
			return candidates;
		}
	};
}
