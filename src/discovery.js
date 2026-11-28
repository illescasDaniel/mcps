import TOML from '@iarna/toml';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Ajv = /** @type {any} */ (require('ajv'));
const addFormats = /** @type {any} */ (require('ajv-formats'));

const schema = JSON.parse(readFileSync(new URL('../schemas/server-2025-12-11.json', import.meta.url), 'utf8'));
const ajv = new Ajv({ strict: false }); addFormats(ajv);
const validateServer = ajv.compile(schema);
const supportedSchemas = new Set([
	'https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json',
	'https://static.modelcontextprotocol.io/schemas/2025-10-17/server.schema.json',
	'https://static.modelcontextprotocol.io/schemas/2025-09-29/server.schema.json',
	'https://static.modelcontextprotocol.io/schemas/2025-07-09/server.schema.json'
]);
const legacySchema20250709 = 'https://static.modelcontextprotocol.io/schemas/2025-07-09/server.schema.json';
const ignoredRegistryTypes = new Set(['oci', 'nuget', 'mcpb', 'cargo']);
const inputFields = ['name', 'type', 'valueHint', 'value', 'variables', 'description', 'isRequired', 'isSecret', 'default', 'choices', 'format', 'placeholder', 'isRepeated'];
function checkInput(input) {
	if (Object.keys(input).some(key => !inputFields.includes(key)) || input.isRepeated) throw new Error('Unsupported input metadata');
	for (const [name, variable] of Object.entries(input.variables || {})) {
		if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || Object.keys(variable).some(key => !inputFields.includes(key)) || variable.variables) throw new Error('Unsupported variable metadata');
	}
}

const snakeInputKeys = { is_required: 'isRequired', is_secret: 'isSecret', value_hint: 'valueHint', is_repeated: 'isRepeated' };
const snakePkgKeys = { registry_type: 'registryType', registry_base_url: 'registryBaseUrl', runtime_hint: 'runtimeHint', runtime_arguments: 'runtimeArguments', package_arguments: 'packageArguments', environment_variables: 'environmentVariables', file_sha256: 'fileSha256' };

function mapKeys(obj, mapping) {
	if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return obj;
	const out = {};
	for (const [k, v] of Object.entries(obj)) out[mapping[k] || k] = v;
	return out;
}

function normalizeInput20250709(input) {
	const mapped = mapKeys(input, snakeInputKeys);
	if (mapped?.variables && typeof mapped.variables === 'object' && !Array.isArray(mapped.variables)) {
		mapped.variables = Object.fromEntries(Object.entries(mapped.variables).map(([k, v]) => [k, mapKeys(v, snakeInputKeys)]));
	}
	return mapped;
}

function normalizeServerDoc(doc) {
	if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return doc;
	if (doc.$schema && !supportedSchemas.has(doc.$schema)) throw new Error('Invalid or unsupported server.json schema');
	const isPre20251211 = !!doc.$schema && doc.$schema !== 'https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json';
	const copy = { ...doc };
	// Descriptions are display-only; tolerate publishers exceeding the Registry's
	// 100-character limit without weakening validation of executable metadata.
	if (typeof copy.description === 'string' && copy.description.length > 100) copy.description = copy.description.slice(0, 100);
	if (isPre20251211 && typeof copy.status === 'string' && ['active', 'deprecated', 'deleted'].includes(copy.status)) delete copy.status;
	if (isPre20251211 && Array.isArray(copy.environment_variables)) { copy.environmentVariables = copy.environment_variables.map(normalizeInput20250709); delete copy.environment_variables; }
	if (doc.$schema === legacySchema20250709) {
		if (Array.isArray(copy.packages)) {
			copy.packages = copy.packages.map(raw => {
				const pkg = mapKeys(raw, snakePkgKeys);
				if (Array.isArray(pkg.runtimeArguments)) pkg.runtimeArguments = pkg.runtimeArguments.map(normalizeInput20250709);
				if (Array.isArray(pkg.packageArguments)) pkg.packageArguments = pkg.packageArguments.map(normalizeInput20250709);
				if (Array.isArray(pkg.environmentVariables)) pkg.environmentVariables = pkg.environmentVariables.map(normalizeInput20250709);
				return pkg;
			});
		}
		if (Array.isArray(copy.remotes)) {
			copy.remotes = copy.remotes.map(raw => {
				const remote = { ...raw };
				if (Array.isArray(remote.headers)) remote.headers = remote.headers.map(normalizeInput20250709);
				if (remote.variables && typeof remote.variables === 'object' && !Array.isArray(remote.variables)) remote.variables = Object.fromEntries(Object.entries(remote.variables).map(([k, v]) => [k, normalizeInput20250709(v)]));
				return remote;
			});
		}
	}
	return copy;
}

/** @param {string} url @returns {string} */
export function normalizeRepoUrl(url) {
	let s = url.trim().replace(/^git\+/, '');
	if (/^git@github\.com:/i.test(s)) s = `https://github.com/${s.slice('git@github.com:'.length)}`;
	else if (/^(?:ssh:\/\/git@|git:\/\/)github\.com\//i.test(s)) s = `https://github.com/${s.replace(/^(?:ssh:\/\/git@|git:\/\/)github\.com\//i, '')}`;
	return s.replace(/(?:\.git)?\/$|\.git$/g, '').toLowerCase();
}

const limit = 2 * 1024 * 1024;
const semverId = '(?:0|[1-9]\\d*|\\d*[A-Za-z-][0-9A-Za-z-]*)';
const npmPin = new RegExp(`^(?:0|[1-9]\\d*)\\.(?:0|[1-9]\\d*)\\.(?:0|[1-9]\\d*)(?:-${semverId}(?:\\.${semverId})*)?(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?$`);
const pypiPin = /^\d+(\.\d+)*((a|b|rc)\d+)?(\.post\d+)?(\.dev\d+)?$/;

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

/** @param {string} value */
export function validateRemoteUrl(value) {
	const url = new URL(value);
	if (url.username || url.password || (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) throw new Error('Remote URL must use HTTPS or HTTP on loopback');
	return url;
}

export function repository(source) {
	let ref; let subpath; let owner; let name;
	const shortMatch = /^([\w.-]+)\/([\w.-]+)$/.exec(source);
	const shortTreeMatch = /^([\w.-]+)\/([\w.-]+)\/tree\/([^/]+)(?:\/(.+))?$/.exec(source);
	if (shortMatch) { owner = shortMatch[1]; name = shortMatch[2]; }
	else if (shortTreeMatch) {
		owner = shortTreeMatch[1]; name = shortTreeMatch[2];
		ref = decodeURIComponent(shortTreeMatch[3]);
		subpath = shortTreeMatch[4] ? shortTreeMatch[4].split('/').map(decodeURIComponent).join('/') : undefined;
	}
	else {
		let url; try { url = new URL(source); } catch { throw new Error('Invalid source'); }
		if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('Invalid URL');
		if (url.hostname !== 'github.com') {
			if (/^(?:www\.)?github\.com\.?$/i.test(url.hostname)) throw new Error('Use https://github.com/owner/repo for GitHub repositories');
			return { endpoint: validateRemoteUrl(url.href).href };
		}
		if (url.protocol !== 'https:') throw new Error('GitHub repository URLs must use HTTPS');
		if (url.search || url.hash) throw new Error('Invalid repository URL');
		const repoMatch = /^\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(url.pathname);
		if (repoMatch) { owner = repoMatch[1]; name = repoMatch[2]; }
		else {
			const treeMatch = /^\/([\w.-]+)\/([\w.-]+)\/tree\/([^/]+)(?:\/(.+?))?\/?$/.exec(url.pathname);
			if (!treeMatch) throw new Error('Invalid repository URL');
			owner = treeMatch[1]; name = treeMatch[2];
			ref = decodeURIComponent(treeMatch[3]);
			subpath = treeMatch[4] ? treeMatch[4].split('/').map(decodeURIComponent).join('/') : undefined;
		}
	}
	if (['.', '..'].includes(owner) || ['.', '..'].includes(name)) throw new Error('Invalid repository');
	if (ref && (/^[0-9a-f]{7,40}$/i.test(ref) || /^refs\//i.test(ref))) throw new Error('Unsafe repository ref');
	if (ref && [ref, ...(subpath ? subpath.split('/') : [])].some(x => !x || x === '.' || x === '..' || /[%\\?#\u0000-\u001f\u007f-\u009f]/.test(x))) throw new Error('Invalid repository URL');
	return { owner, name, url: `https://github.com/${owner}/${name}`, ...(ref ? { ref } : {}), ...(subpath ? { subpath } : {}) };
}

/** @returns {import('./domain/types.js').Candidate} */
export function goCandidate(manifest, moduleName, repo) {
	if (!manifest || manifest.version !== 1 || !manifest.go || Object.keys(manifest).sort().join(',') !== 'go,version') throw new Error('Invalid mcps.json');
	const go = manifest.go;
	const base = `github.com/${repo.owner || new URL(repo.url).pathname.split('/')[1]}/${repo.name}`;
	if (!(moduleName === base || moduleName?.startsWith(`${base}/`))) throw new Error('Go module must belong to source repository');
	if (Object.keys(go).sort().join(',') !== 'package,requires,version' || typeof moduleName !== 'string' || typeof go.package !== 'string' || !(go.package === moduleName || go.package.startsWith(`${moduleName}/`)) || !/^[A-Za-z0-9][A-Za-z0-9._~+\/-]*$/.test(go.package) || go.package.split('/').some(x => !x || x === '..' || x === '.' || x.startsWith('-')) || !(go.version === 'latest' || /^v\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/.test(go.version)) || !Array.isArray(go.requires) || !go.requires.every(x => typeof x === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.+-]*$/.test(x))) throw new Error('Invalid Go metadata');
	return { name: repo.name, source: 'mcps.json', evidence: [repo.url], requires: go.requires, authoritative: true, pinned: go.version !== 'latest', server: { type: 'stdio', command: 'go', args: ['run', `${go.package}@${go.version}`], env: {} } };
}

/** @param {any} raw @param {string} source @returns {import('./domain/types.js').Candidate[]} */
export function serverCandidates(raw, source) {
	const doc = normalizeServerDoc(raw);
	if (!doc || typeof doc !== 'object' || !validateServer(doc)) throw new Error('Invalid or unsupported server.json schema');
	if (Object.keys(doc).some(key => !['$schema', '_meta', 'description', 'environmentVariables', 'icons', 'license', 'name', 'packages', 'remotes', 'repository', 'title', 'version', 'websiteUrl'].includes(key))) throw new Error('Unsupported server metadata field');
	/** @type {import('./domain/types.js').Candidate[]} */
	const result = []; const skipped = new Set();
	if ((doc.packages !== undefined && !Array.isArray(doc.packages)) || (doc.remotes !== undefined && !Array.isArray(doc.remotes)) || (doc.environmentVariables !== undefined && !Array.isArray(doc.environmentVariables))) throw new Error('Invalid server metadata');
	const directOpenCodeTools = doc._meta?.['io.modelcontextprotocol.registry/publisher-provided']?.['io.github.illescasDaniel/mcps']?.opencode?.codemode === false;
	const sharedEnv = (doc.environmentVariables || []).map(normalizeInput20250709);
	for (const value of sharedEnv) { checkInput(value); if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(value.name || '')) throw new Error('Invalid environment metadata'); }
	for (const pkg of doc.packages || []) {
		if (ignoredRegistryTypes.has(pkg?.registryType)) { skipped.add(pkg.registryType); continue; }
		if (!['npm', 'pypi'].includes(pkg.registryType) || pkg.transport?.type !== 'stdio' || typeof pkg.identifier !== 'string' || !pkg.identifier) throw new Error('Unsupported or incomplete package metadata');
		if (Object.keys(pkg.transport).some(key => key !== 'type')) throw new Error('Unsupported transport metadata');
		if (Object.keys(pkg).some(key => !['registryType', 'identifier', 'version', 'transport', 'runtimeHint', 'runtimeArguments', 'packageArguments', 'environmentVariables', 'registryBaseUrl', 'fileSha256'].includes(key))) throw new Error('Unsupported package metadata field');
		if (typeof pkg.version === 'string' && !/^[A-Za-z0-9][A-Za-z0-9.+_-]*$/.test(pkg.version)) throw new Error(`Unsupported package version: ${pkg.version}`);
		if (!(pkg.registryType === 'npm' ? /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(pkg.identifier) : /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(pkg.identifier)) || (pkg.version !== undefined && !/^[A-Za-z0-9][A-Za-z0-9.+_-]*$/.test(pkg.version)) || (pkg.runtimeHint && pkg.runtimeHint !== (pkg.registryType === 'npm' ? 'npx' : 'uvx')) || (pkg.registryBaseUrl && pkg.registryBaseUrl.replace(/\/$/, '') !== (pkg.registryType === 'npm' ? 'https://registry.npmjs.org' : 'https://pypi.org')) || pkg.fileSha256) throw new Error('Unsupported or invalid package metadata');
		if (pkg.runtimeArguments?.length) throw new Error('runtimeArguments are not supported');
		const inputs = [];
		const args = (values = []) => values.map(x => {
			checkInput(x);
			if (x.type === 'named' && !/^--?[A-Za-z0-9][A-Za-z0-9-]*$/.test(x.name)) throw new Error('Unsupported argument metadata');
			const token = { flag: x.type === 'named' ? x.name : undefined, label: x.name || x.valueHint || 'argument', descriptor: x };
			inputs.push(token);
			return token;
		});
		const env = Object.create(null); const requiredEnv = []; const pendingEnv = [];
		const envInputs = Object.create(null);
		for (const value of [...sharedEnv, ...(pkg.environmentVariables || []).map(normalizeInput20250709)]) { checkInput(value); if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(value.name || '')) throw new Error('Invalid environment metadata'); envInputs[value.name] = value; }
		for (const value of Object.values(envInputs)) if (typeof value.value === 'string' && !/[{}]/.test(value.value) && !value.isSecret) env[value.name] = value.value; else { pendingEnv.push(value); if (value.isRequired) requiredEnv.push(value.name); }
		const pinned = typeof pkg.version === 'string' && (pkg.registryType === 'npm' ? npmPin : pypiPin).test(pkg.version);
		const spec = pkg.identifier + (pinned ? (pkg.registryType === 'npm' ? '@' : '==') + pkg.version : '');
		const runtimeArgs = args(pkg.runtimeArguments); const packageArgs = args(pkg.packageArguments);
		result.push({ name: doc.name.split('/').at(-1), source, evidence: [], requires: [], requiredEnv, pendingEnv, authoritative: true, pinned, package: { registryType: pkg.registryType, identifier: pkg.identifier, version: pkg.version, spec, runtimeArgs, packageArgs }, server: { type: 'stdio', command: pkg.registryType === 'npm' ? 'npx' : 'uvx', args: [], env, ...(directOpenCodeTools ? { opencodeCodemode: false } : {}) } });
	}
	for (const remote of doc.remotes || []) {
		if (!['streamable-http', 'sse'].includes(remote.type) || typeof remote.url !== 'string' || !/^https?:\/\//.test(remote.url)) throw new Error('Unsupported or incomplete remote metadata');
		if (Object.keys(remote).some(key => !['type', 'url', 'headers', 'variables'].includes(key))) throw new Error('Unsupported remote metadata field');
		const variables = Object.create(null);
		for (const [name, descriptor] of Object.entries(remote.variables || {})) { checkInput(descriptor); if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error('Invalid remote URL variable'); variables[name] = { ...normalizeInput20250709(descriptor), name }; }
		const placeholders = [...remote.url.matchAll(/\{([^{}]+)\}/g)].map(match => match[1]);
		if (placeholders.some(name => !Object.hasOwn(variables, name)) || Object.values(variables).some(x => x.isSecret)) throw new Error('Unsupported remote URL variables');
		const pendingUrlVariables = [...new Set(placeholders)].map(name => variables[name]);
		validateRemoteUrl(remote.url.replace(/\{[^{}]+\}/g, 'placeholder.invalid'));
		const headers = Object.create(null); const requiredHeaders = []; const pendingHeaders = [];
		for (const header of remote.headers || []) { checkInput(header); if (!/^[!#$%&'*+.^_`|~\w-]+$/.test(header.name || '')) throw new Error('Invalid header metadata'); if (typeof header.value === 'string' && !/[{}]/.test(header.value)) headers[header.name] = header.value; else { pendingHeaders.push(header); if (header.isRequired) requiredHeaders.push(header.name); } }
		result.push({ name: doc.name.split('/').at(-1), source, evidence: [], requires: [], requiredHeaders, pendingHeaders, pendingUrlVariables, authoritative: true, pinned: true, server: { type: remote.type === 'sse' ? 'sse' : 'http', url: remote.url, headers } });
	}
	if (!result.length) throw new Error(`No supported server in metadata${skipped.size ? ` (unsupported package types: ${[...skipped].join(', ')})` : ''}`);
	return result;
}

/** @param {(message: string) => void} [report] @returns {import('./ports/index.js').DiscoveryPort} */
export function createDiscovery(report = () => {}) {
	async function file(repo, path, subpath = repo.subpath) {
		const target = subpath ? `${subpath}/${path}` : path;
		const prefix = `/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/`;
		const url = new URL(`https://raw.githubusercontent.com${prefix}${encodeURIComponent(repo.sha || repo.ref || 'HEAD')}/${target.split('/').map(encodeURIComponent).join('/')}`);
		if (!url.pathname.startsWith(prefix)) throw new Error('Invalid repository path');
		return fetchText(url.href, true);
	}
	async function enrich(candidates, repo, subpath = repo.subpath) {
		for (const candidate of candidates) {
			candidate.evidence = [repo.url, candidate.source, ...candidate.evidence];
			const pkg = candidate.package; if (!pkg) continue;
			if (pkg.registryType === 'npm' && pkg.version) {
				const data = await fetchJson(`https://registry.npmjs.org/${encodeURIComponent(pkg.identifier)}/${encodeURIComponent(candidate.pinned ? pkg.version : 'latest')}`, true);
				if (candidate.pinned && !await makeSameRepo(repo)(typeof data?.repository === 'string' ? data.repository : data?.repository?.url)) {
					candidate.authoritative = false;
					report(`npm package repository does not match ${repo.url}; confirmation required`);
				}
				const bins = typeof data?.bin === 'string' ? [pkg.identifier.split('/').at(-1)] : Object.keys(data?.bin || {});
				candidate.executables = bins.filter(bin => /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(bin));
			} else if (pkg.registryType === 'pypi') {
				const raw = await file(repo, 'pyproject.toml', subpath);
				if (raw) { const project = /** @type {any} */ (TOML.parse(raw).project); if (project?.name?.toLowerCase() === pkg.identifier.toLowerCase()) candidate.executables = Object.keys(project.scripts || {}).filter(bin => /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(bin)); }
			}
		}
		return candidates;
	}
	function makeSameRepo(repo) {
		const expected = normalizeRepoUrl(repo.url);
		/** @type {Promise<string | null> | null} */
		let redirectPromise = null;
		const resolveRedirect = () => (redirectPromise ??= (async () => {
			try {
				const res = await fetch(repo.url, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(10000) });
				const loc = [301, 302, 307, 308].includes(res.status) ? res.headers.get('location') : null;
				if (!loc) return null;
				const next = new URL(loc, repo.url);
				return next.hostname === 'github.com' ? normalizeRepoUrl(next.href) : null;
			} catch { return null; }
		})());
		return async url => {
			if (typeof url !== 'string') return false;
			const actual = normalizeRepoUrl(url);
			if (actual === expected) return true;
			if (!actual.startsWith('https://github.com/')) return false;
			return (await resolveRedirect()) === actual;
		};
	}
	async function inspectPackageFiles(repo, nodeFile, pythonFile, sameRepo) {
		/** @type {import('./domain/types.js').Candidate[]} */
		const out = [];
		if (nodeFile) {
			const pkg = JSON.parse(nodeFile);
			if (!pkg.private && typeof pkg.name === 'string' && /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(pkg.name) && pkg.bin) {
				const published = await fetchJson(`https://registry.npmjs.org/${encodeURIComponent(pkg.name)}`, true);
				const latest = published?.['dist-tags']?.latest; const data = published?.versions?.[latest];
				if (data && npmPin.test(latest || '') && await sameRepo(typeof data.repository === 'string' ? data.repository : data.repository?.url)) {
					const bins = typeof data.bin === 'string' ? [pkg.name.split('/').at(-1)] : Object.keys(data.bin || {});
					const corroborated = bins.length === 1;
					for (const bin of bins) if (/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(bin)) out.push({ name: bin, source: 'npm package metadata', evidence: [repo.url], requires: [], authoritative: false, corroborated, pinned: true, provenancePackage: { registryType: 'npm', identifier: pkg.name, version: latest }, server: { type: 'stdio', command: 'npx', args: ['-y', '--package', `${pkg.name}@${latest}`, bin], env: {} } });
				} else report('npm package missing or repository does not match');
			}
		}
		if (pythonFile) {
			const project = /** @type {any} */ (TOML.parse(pythonFile).project);
			if (typeof project?.name === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(project.name) && project.scripts) {
				const published = await fetchJson(`https://pypi.org/pypi/${encodeURIComponent(project.name)}/json`, true);
				const urls = Object.values(published?.info?.project_urls || {});
				let matched = false;
				for (const url of urls) if (await sameRepo(url)) { matched = true; break; }
				if (pypiPin.test(published?.info?.version || '') && matched) {
					const scripts = Object.keys(project.scripts);
					const corroborated = scripts.length === 1;
					for (const bin of scripts) if (/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(bin)) out.push({ name: bin, source: 'PyPI package metadata', evidence: [repo.url], requires: [], authoritative: false, corroborated, pinned: true, provenancePackage: { registryType: 'pypi', identifier: project.name, version: published.info.version }, server: { type: 'stdio', command: 'uvx', args: ['--from', `${project.name}==${published.info.version}`, bin], env: {} } });
				} else report('PyPI package missing or repository does not match');
			}
		}
		return out;
	}
	return {
		resolve: async source => {
			const repo = repository(source);
			if ('endpoint' in repo || !repo.ref) return repo;
			const base = `https://api.github.com/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}`;
			try {
				const branch = await fetchJson(`${base}/branches/${encodeURIComponent(repo.ref)}`, true, githubHeaders());
				const tag = branch ? null : await fetchJson(`${base}/git/ref/tags/${encodeURIComponent(repo.ref)}`, true, githubHeaders());
				if (!branch && !tag) throw new Error('Branch or tag does not exist');
				let object = branch ? { type: 'commit', sha: branch.commit?.sha } : tag.object;
				for (let depth = 0; object?.type === 'tag' && depth < 5; depth++) {
					if (!/^[0-9a-f]{40}$/i.test(object.sha || '')) throw new Error('Invalid tag object');
					object = (await fetchJson(`${base}/git/tags/${object.sha}`, false, githubHeaders())).object;
				}
				if (object?.type !== 'commit' || !/^[0-9a-f]{40}$/i.test(object.sha || '')) throw new Error('Invalid ref commit');
				const info = await fetchJson(base, false, githubHeaders());
				if (typeof info?.default_branch !== 'string') throw new Error('Missing default branch');
				return { ...repo, sha: object.sha, nonDefaultRef: !branch || repo.ref !== info.default_branch };
			} catch (error) { throw new Error(`Unable to verify repository ref: ${error instanceof Error ? error.message : 'unknown error'}`); }
		},
		readServerManifest: async repo => { const raw = await file(repo, 'server.json'); return raw === null ? null : enrich(serverCandidates(JSON.parse(raw), 'server.json'), repo); },
		findRegistryCandidates: async (repo, strict = false) => {
			let cursor; let count = 0; let pages = 0; const found = []; const seen = new Set();
			const expected = normalizeRepoUrl(repo.url);
			try {
				do {
					if (++pages > 10) throw new Error('Registry search page limit reached');
					const term = repo.name.length >= 3 ? repo.name : `${repo.owner}/${repo.name}`;
					const query = new URLSearchParams({ search: term, version: 'latest', limit: '100' }); if (cursor) query.set('cursor', cursor);
					const data = await fetchJson(`https://registry.modelcontextprotocol.io/v0.1/servers?${query}`);
					if (!data || typeof data !== 'object' || !Array.isArray(data.servers) || (data.metadata !== undefined && (typeof data.metadata !== 'object' || data.metadata === null))) throw new Error('Registry response malformed');
					for (const item of data.servers) {
						if (++count > 100) throw new Error('Registry search limit reached');
						const server = item.server;
						const repoMatches = typeof server?.repository?.url === 'string' && normalizeRepoUrl(server.repository.url) === expected && (!repo.subpath || server.repository.subfolder === repo.subpath);
						if (repoMatches && item._meta?.['io.modelcontextprotocol.registry/official']?.status === 'active') {
							const trusted = typeof server.name === 'string' && server.name.toLowerCase().startsWith(`io.github.${repo.owner.toLowerCase()}/`);
							for (const candidate of serverCandidates(server, 'MCP registry')) {
								candidate.authoritative = trusted;
								candidate.corroborated = false;
								candidate.evidence = [server.name];
								found.push(candidate);
							}
						}
					}
					cursor = data.metadata?.nextCursor;
					if (cursor !== undefined && cursor !== null && (typeof cursor !== 'string' || !cursor || seen.has(cursor))) throw new Error('Registry cursor invalid or repeated');
					if (cursor) seen.add(cursor); else cursor = undefined;
					if (cursor && count >= 100) throw new Error('Registry search limit reached');
				} while (cursor);
			} catch (error) { report(`Registry search unavailable or incomplete: ${error instanceof Error ? error.message : 'unknown error'}`); if (strict) throw new Error('Registry search incomplete; rerun interactively or use --command'); return []; }
			if (!found.length) report('No exact active registry match found');
			return enrich(found, repo);
		},
		findPackageCandidates: async repo => {
			const [manifest, mod, nodeFile, pythonFile] = await Promise.all([file(repo, 'mcps.json'), file(repo, 'go.mod'), file(repo, 'package.json'), file(repo, 'pyproject.toml')]);
			if (manifest) { const moduleName = /^module\s+(\S+)/m.exec(mod || '')?.[1]; return [goCandidate(JSON.parse(manifest), moduleName, repo)]; }
			const sameRepo = makeSameRepo(repo);
			/** @type {import('./domain/types.js').Candidate[]} */
			const candidates = await inspectPackageFiles(repo, nodeFile, pythonFile, sameRepo);
			if (!candidates.length && !repo.subpath) {
				const pkg = nodeFile ? JSON.parse(nodeFile) : null;
				let patterns = Array.isArray(pkg?.workspaces) ? pkg.workspaces : (Array.isArray(pkg?.workspaces?.packages) ? pkg.workspaces.packages : []);
				if (!patterns.length && nodeFile) {
					const pnpmWorkspace = await file(repo, 'pnpm-workspace.yaml');
					if (pnpmWorkspace) patterns = pnpmWorkspace.split('\n').filter(line => line.length <= 4096).map(line => line.trim()).filter(line => line.startsWith('- ')).map(line => line.slice(2).trim().replace(/^['"]|['"]$/g, '')).filter(line => line && !/[#'"]/.test(line));
				}
				const parents = [...new Set(patterns.filter(p => typeof p === 'string' && p.endsWith('/*')).map(p => p.slice(0, -2).replace(/^\.\//, '').replace(/\/+$/, '')).filter(p => p && !p.split('/').some(s => !s || s === '.' || s === '..' || s.includes('*'))))].slice(0, 5);
				/** @type {string[]} */
				const subdirs = [];
				for (const parent of parents) {
					if (subdirs.length >= 100) break;
					const entries = await fetchJson(`https://api.github.com/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/contents/${parent.split('/').map(encodeURIComponent).join('/')}${repo.sha ? `?ref=${repo.sha}` : ''}`, true, githubHeaders());
					if (Array.isArray(entries)) for (const entry of entries) if (entry.type === 'dir' && /^[A-Za-z0-9][\w.-]*$/.test(entry.name) && subdirs.length < 100) subdirs.push(`${parent}/${entry.name}`);
				}
				for (let i = 0; i < subdirs.length; i += 10) {
					const batch = await Promise.all(subdirs.slice(i, i + 10).map(async sub => {
						const [subServer, subNode, subPython] = await Promise.all([file(repo, 'server.json', sub), file(repo, 'package.json', sub), file(repo, 'pyproject.toml', sub)]);
						if (subServer) { try { return await enrich(serverCandidates(JSON.parse(subServer), `${sub}/server.json`), repo, sub); } catch { /* ignore invalid workspace server.json */ } }
						return inspectPackageFiles(repo, subNode, subPython, sameRepo);
					}));
					candidates.push(...batch.flat());
				}
			}
			if (mod) {
				const moduleName = /^module\s+(\S+)/m.exec(mod)?.[1];
				const cmdPath = repo.subpath ? `${repo.subpath}/cmd` : 'cmd';
				const [entries, mainGo] = await Promise.all([
					fetchJson(`https://api.github.com/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/contents/${cmdPath.split('/').map(encodeURIComponent).join('/')}${repo.sha ? `?ref=${repo.sha}` : ''}`, true, githubHeaders()),
					file(repo, 'main.go')
				]);
				const validModule = moduleName && /^[A-Za-z0-9][A-Za-z0-9._~+\/-]*$/.test(moduleName) && !moduleName.split('/').some(x => x === '..' || x === '.');
				if (validModule && mainGo && /^\s*package\s+main\b/m.test(mainGo)) {
					const pkgPath = repo.subpath ? `${moduleName}/${repo.subpath}` : moduleName;
					const name = repo.subpath ? /** @type {string} */ (repo.subpath.split('/').at(-1)) : repo.name;
					candidates.push({ name, source: 'Go root package', evidence: [repo.url], requires: ['go'], authoritative: false, pinned: false, server: { type: 'stdio', command: 'go', args: ['run', `${pkgPath}@latest`], env: {} } });
				}
				if (Array.isArray(entries)) for (const entry of entries.slice(0, 100)) if (entry.type === 'dir' && /^[A-Za-z0-9][\w.-]*$/.test(entry.name) && validModule) {
					const base = repo.subpath ? `${moduleName}/${repo.subpath}` : moduleName;
					candidates.push({ name: entry.name, source: 'Go cmd directory', evidence: [repo.url], requires: ['go'], authoritative: false, pinned: false, server: { type: 'stdio', command: 'go', args: ['run', `${base}/cmd/${entry.name}@latest`], env: {} } });
				}
				if (Array.isArray(entries) && entries.length > 100) report('Go candidate limit reached');
			}
			return candidates;
		}
	};
}
