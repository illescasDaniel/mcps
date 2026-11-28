/** Supported client adapters. */
export type Agent = 'codex' | 'claude-code' | 'opencode' | 'cursor' | 'gemini-cli';
export type Scope = 'project' | 'global';

export interface Repository {
	owner: string;
	name: string;
	url: string;
	ref?: string;
	sha?: string;
	nonDefaultRef?: boolean;
	subpath?: string;
}

export interface StdioServer {
	type: 'stdio';
	command: string;
	args: string[];
	env: Record<string, string>;
	opencodeCodemode?: false;
}

export interface RemoteServer {
	type: 'http' | 'sse';
	url: string;
	headers: Record<string, string>;
}

export type Server = StdioServer | RemoteServer;

/** Repository-owned extension; not an official MCP Registry format. */
export interface GoManifestV1 {
	version: 1;
	go: { package: string; version: string; requires: string[] };
}

export interface Candidate {
	name: string;
	server: Server;
	source: string;
	evidence: string[];
	requires: string[];
	requiredEnv?: string[];
	requiredHeaders?: string[];
	pendingEnv?: NamedInputDescriptor[];
	pendingHeaders?: NamedInputDescriptor[];
	pendingUrlVariables?: NamedInputDescriptor[];
	sensitiveArgs?: number[];
	sensitiveEnv?: string[];
	sensitiveHeaders?: string[];
	executables?: string[];
	package?: PackageCandidate;
	provenancePackage?: { registryType: 'npm' | 'pypi'; identifier: string; version: string };
	/** Inferred candidates require confirmation even when unique. */
	authoritative: boolean;
	/** A single published package executable with a matching repository URL and pinned version. */
	corroborated?: boolean;
	pinned: boolean;
}

export interface InputDescriptor {
	name?: string;
	value?: string;
	default?: string;
	isSecret?: boolean;
	isRequired?: boolean;
	choices?: string[];
	format?: 'string' | 'number' | 'boolean' | 'filepath';
	variables?: Record<string, InputDescriptor>;
}

export interface NamedInputDescriptor extends InputDescriptor { name: string }

export interface PackageCandidate {
	registryType: 'npm' | 'pypi';
	identifier: string;
	version?: string;
	spec: string;
	runtimeArgs: (string | { flag?: string; label: string; descriptor: InputDescriptor })[];
	packageArgs: (string | { flag?: string; label: string; descriptor: InputDescriptor })[];
}

export interface InstallRequest {
	source: string;
	agents: Agent[];
	scope: Scope;
	name?: string;
	transport?: 'stdio' | 'http' | 'sse';
	command?: string;
	args: string[];
	env: Record<string, string>;
	allowEnv?: string[];
	yes: boolean;
	overwrite: boolean;
}

export type ExistingEntry =
	| { kind: 'absent'; path?: string; duplicates?: { name: string; launch: string }[] }
	| { kind: 'identical' | 'update'; path?: string }
	| { kind: 'conflict'; server: Server; path?: string };

export interface TargetResult {
	agent: Agent;
	status: 'written' | 'unchanged' | 'failed' | 'skipped';
	message?: string;
	path?: string;
}

export interface InstallResult {
	package?: { registryType: 'npm' | 'pypi'; identifier: string; version: string };
	scope: Scope;
	targets: TargetResult[];
	success: boolean;
}
