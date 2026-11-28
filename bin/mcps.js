#!/usr/bin/env node
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { Writable } from 'node:stream';
import { parseArgs } from 'node:util';
import { safe } from '../src/safe.js';
import { checkNpmProvenance, checkPyPIProvenance } from '../src/provenance.js';
import { install } from '../src/install.js';
import { createDiscovery } from '../src/discovery.js';
import { config, runtime } from '../src/adapters.js';
import { normalizeAgent, supportedAgents } from '../src/agents.js';

/** @param {string} value @returns {value is import('../src/domain/types.js').Agent} */
const isAgent = value => supportedAgents.includes(/** @type {import('../src/domain/types.js').Agent} */ (value));

const help = `Usage: mcps add <owner/repo|URL> [options]
       mcps remove <name> [--agent <agent> ...] [--global] [--yes]
  -a, --agent <agent>   Target agent: codex, claude-code (claude), opencode,
                        cursor, gemini-cli (gemini); repeatable
  -g, --global          Use global configuration
  -n, --name <name>     Override server name
      --transport <t>   Filter candidate transport: stdio, http, sse
      --command <path>  Explicit server executable
      --arg <value>     Command argument (repeatable)
      --env <KEY=VALUE> Environment variable (repeatable)
      --allow-env <NAME> Allow a dangerous environment variable (repeatable)
  -y, --yes             Skip review when unambiguous or corroborated
      --overwrite       Replace conflicting entries
  -h, --help            Show this help
Exit status: 0 success; nonzero on failure or cancellation.`;

const normalizeTransport = value => value === 'streamable-http' ? 'http' : value;

/** @param {import('../src/domain/types.js').Candidate} candidate */
function describeCandidate(candidate) {
	if (candidate.server.type === 'stdio') {
		const cmd = [candidate.server.command, ...candidate.server.args].join(' ');
		const pkg = candidate.package ? ` (${candidate.package.spec})` : '';
		return `${candidate.name} (${candidate.source}${candidate.evidence?.length ? `; ${candidate.evidence.join(', ')}` : ''}) — stdio: ${cmd}${pkg}`;
	}
	const url = new URL(candidate.server.url);
	return `${candidate.name} (${candidate.source}) — ${candidate.server.type}: ${url.href}`;
}

async function main() {
	const { values, positionals } = parseArgs({ allowPositionals: true, options: { agent: { type: 'string', short: 'a', multiple: true }, global: { type: 'boolean', short: 'g' }, name: { type: 'string', short: 'n' }, transport: { type: 'string' }, command: { type: 'string' }, arg: { type: 'string', multiple: true }, env: { type: 'string', multiple: true }, 'allow-env': { type: 'string', multiple: true }, yes: { type: 'boolean', short: 'y' }, overwrite: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } } });
	if (values.help) { console.log(help); return; }
	if (positionals.length !== 2 || !['add', 'remove', 'uninstall'].includes(positionals[0])) throw new Error(help);
	if (positionals[0] !== 'add' && (values.name || values.transport || values.command || values.arg || values.env || values['allow-env'] || values.overwrite)) throw new Error('Options for add cannot be used with remove');
	const transport = values.transport ? normalizeTransport(values.transport) : undefined;
	if (transport && !['stdio', 'http', 'sse'].includes(transport)) throw new Error('Invalid transport');
	const env = Object.create(null);
	for (const pair of values.env || []) { const i = pair.indexOf('='); if (i < 1) throw new Error('Invalid environment assignment'); env[pair.slice(0, i)] = pair.slice(i + 1); }
	const interactive = !!(stdin.isTTY && stdout.isTTY); let muted = false;
	const output = Object.assign(new Writable({ write(chunk, encoding, callback) { if (!muted) stdout.write(chunk, encoding); callback(); } }), { isTTY: stdout.isTTY });
	const rl = interactive ? createInterface({ input: stdin, output, terminal: true }) : null;
	const ask = async question => { if (!rl) throw new Error('Interactive input unavailable'); return (await rl.question(safe(question))).trim(); };
	/** @satisfies {import('../src/ports/index.js').UserInteractionPort} */
	const interaction = {
		isInteractive: () => interactive,
		report: message => console.log(safe(message)),
		chooseCandidate: async candidates => { candidates.forEach((x, i) => console.log(`${i + 1}. ${safe(describeCandidate(x))}`)); const n = Number(await ask('Select candidate number: ')); return candidates[n - 1] || null; },
		chooseAgents: async (all, detected) => { console.log(`Agents: ${all.join(', ')}; detected: ${detected.join(', ') || 'none'}`); const answer = await ask('Choose agents (comma separated): '); const chosen = answer.split(',').map(x => normalizeAgent(x.trim())).filter(Boolean); if (!chosen.every(isAgent)) throw new Error('Invalid agent'); if (chosen.some(x => !all.includes(x))) throw new Error('Invalid agent'); return chosen; },
		confirmPreview: async (candidate, agents, scope) => { const server = candidate.server.type === 'stdio' ? { type: 'stdio', command: candidate.server.command, args: candidate.server.args.map((arg, i) => candidate.sensitiveArgs?.includes(i) ? '[redacted]' : arg), environment: Object.fromEntries(Object.entries(candidate.server.env).map(([key, value]) => [key, candidate.sensitiveEnv?.includes(key) ? '[redacted]' : value])) } : { type: candidate.server.type, url: new URL(candidate.server.url).href, headers: Object.fromEntries(Object.entries(candidate.server.headers).map(([key, value]) => [key, candidate.sensitiveHeaders?.includes(key) ? '[redacted]' : value])) }; console.log(JSON.stringify({ name: candidate.name, source: candidate.source, evidence: candidate.evidence, server, agents, scope }, (_, value) => typeof value === 'string' ? safe(value) : value, 2)); return /^y(es)?$/i.test(await ask('Write configuration? [y/N] ')); },
		configureOptional: async names => /^y(es)?$/i.test(await ask(`Advanced configuration: set optional environment values (${names.join(', ')})? [y/N] `)),
		chooseDuplicate: async (agent, name, launch) => { const answer = (await ask(`Possible duplicate in ${agent}: ${name} launches ${launch}. Reuse, replace, or keep both? [reuse/replace/both] `)).toLowerCase(); return ['reuse', 'replace', 'both'].includes(answer) ? /** @type {'reuse' | 'replace' | 'both'} */ (answer) : null; },
		confirmOverwrite: async (agent, name) => /^y(es)?$/i.test(await ask(`Replace ${name} in ${agent}? [y/N] `))
		,inputSecret: async label => { if (!rl) throw new Error('Interactive input unavailable'); stdout.write(`${safe(label)}: `); muted = true; try { return await rl.question(''); } finally { muted = false; stdout.write('\n'); } },
		inputValue: async label => ask(`${label}: `)
	};
	try {
		const selected = (values.agent || []).map(normalizeAgent); if (!selected.every(isAgent)) throw new Error('Invalid agent');
		if (positionals[0] !== 'add') {
			const name = positionals[1];
			if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(name) || ['__proto__', 'prototype', 'constructor'].includes(name)) throw new Error('Invalid server name');
			const scope = values.global ? 'global' : 'project';
			const detected = await runtime.detectAgents(scope);
			const targets = [...new Set(selected.length ? selected : values.yes ? detected : await interaction.chooseAgents(supportedAgents, detected) || [])];
			if (!targets.length) throw new Error('No agents selected');
			if (!values.yes && !/^y(es)?$/i.test(await ask(`Remove ${name} from ${targets.join(', ')} (${scope})? [y/N] `))) throw new Error('Cancelled');
			for (const agent of targets) {
				try { console.log(`${agent}: ${await config.remove(agent, scope, name) ? 'removed' : 'not found'}`); }
				catch (error) { console.error(`${agent}: ${safe(error instanceof Error ? error.message : String(error))}`); process.exitCode = 1; }
			}
			return;
		}
		const result = await install({ source: positionals[1], agents: selected, scope: values.global ? 'global' : 'project', name: values.name, transport: /** @type {'stdio' | 'http' | 'sse' | undefined} */ (transport), command: values.command, args: values.arg || [], env, allowEnv: values['allow-env'] || [], yes: !!values.yes, overwrite: !!values.overwrite }, { discovery: createDiscovery(interaction.report), interaction, runtime, config, provenance: (pkg, repo) => pkg.registryType === 'npm' ? checkNpmProvenance(pkg.identifier, pkg.version) : checkPyPIProvenance(pkg.identifier, pkg.version, repo) }); console.log(`Install summary (${result.scope} scope):`); for (const target of result.targets) console.log(`${target.agent}: ${target.status}${target.path ? ` — ${safe(target.path)}` : ''}${target.message ? ` (${safe(target.message)})` : ''}`); if (result.package) console.log(`Package: ${safe(result.package.identifier)}@${safe(result.package.version)}`); if (result.success) console.log('Restart or reload your selected agents to activate the server.'); if (!result.success) process.exitCode = 1;
	} finally { rl?.close(); }
}
main().catch(error => { console.error(`mcps: ${safe(String(error.message))}`); process.exitCode = 1; });
