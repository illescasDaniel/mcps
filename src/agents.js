/** @typedef {import('./domain/types.js').Agent} Agent */

/** @type {Agent[]} */
export const supportedAgents = ['codex', 'claude-code', 'opencode', 'cursor', 'gemini-cli'];

/** @type {Record<string, Agent>} */
export const agentAliases = { claude: 'claude-code', gemini: 'gemini-cli' };

/** @param {string} value @returns {Agent} */
export function normalizeAgent(value) {
	return /** @type {Agent} */ (agentAliases[value] ?? value);
}
