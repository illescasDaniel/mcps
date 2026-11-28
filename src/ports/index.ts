import type { Agent, Candidate, ExistingEntry, InstallRequest, InstallResult, Repository, Scope, Server } from '../domain/types.js';

/** Network and repository implementations must enforce time and size limits. */
export interface DiscoveryPort {
	resolve(source: string): Promise<Repository | { endpoint: string }>;
	readServerManifest(repo: Repository): Promise<Candidate | Candidate[] | null>;
	findRegistryCandidates(repo: Repository, strict?: boolean): Promise<Candidate[]>;
	findPackageCandidates(repo: Repository): Promise<Candidate[]>;
}

/** Both interactive and non-interactive policy are owned by the use case. */
export interface UserInteractionPort {
	isInteractive(): boolean;
	chooseCandidate(candidates: Candidate[]): Promise<Candidate | null>;
	chooseAgents(available: Agent[], detected: Agent[]): Promise<Agent[] | null>;
	confirmPreview(candidate: Candidate, agents: Agent[], scope: Scope): Promise<boolean>;
	configureOptional?(names: string[]): Promise<boolean>;
	chooseDuplicate?(agent: Agent, name: string, launch: string): Promise<'reuse' | 'replace' | 'both' | null>;
	confirmOverwrite(agent: Agent, name: string): Promise<boolean>;
	inputSecret(label: string): Promise<string>;
	inputValue(label: string): Promise<string>;
	report(message: string): void;
}

export interface RuntimePort {
	detectAgents(scope: Scope): Promise<Agent[]>;
	hasExecutable(name: string): Promise<boolean>;
}

/** Implementations preserve unrelated settings and reject unsafe or unsupported writes. */
export interface ClientConfigPort {
	remove?(agent: Agent, scope: Scope, name: string): Promise<boolean>;
	inspect(agent: Agent, scope: Scope, name: string, server: Server): Promise<ExistingEntry>;
	write(agent: Agent, scope: Scope, name: string, server: Server, secret?: boolean): Promise<string | void>;
	/** Restrict an existing configuration file that holds user-typed secrets to its owner. */
	protect?(agent: Agent, scope: Scope): Promise<string | void>;
}

export interface InstallUseCase {
	install(request: InstallRequest): Promise<InstallResult>;
}

export interface InstallPorts {
	discovery: DiscoveryPort;
	interaction: UserInteractionPort;
	runtime: RuntimePort;
	config: ClientConfigPort;
	provenance?: (pkg: { registryType: 'npm' | 'pypi'; identifier: string; version: string }, repository: string) => Promise<{ status: string; detail: string }>;
}
