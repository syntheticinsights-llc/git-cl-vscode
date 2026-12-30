import * as fs from 'fs';
import * as path from 'path';
import { ChangelistStore } from '../core/changelists/changelistStore';
import {
	getCurrentBranch,
	getGitCommonDir,
	getGitRoot,
	getGitStatus,
} from '../core/git/gitUtils';
import { expandHomePath, WebConfig } from './config';

export class RepoValidationError extends Error {
	constructor(readonly status: number, message: string) {
		super(message);
		this.name = 'RepoValidationError';
	}
}

export interface ScannedRepo {
	root: string;
	name: string;
	favorite: boolean;
}

export interface RepoSummary extends ScannedRepo {
	branch: string | null;
	changelistCount: number;
	changedCount: number;
}

const nameCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

function compareRepoEntries(left: ScannedRepo, right: ScannedRepo): number {
	return Number(right.favorite) - Number(left.favorite)
		|| nameCollator.compare(left.name, right.name)
		|| nameCollator.compare(left.root, right.root);
}

function sortScannedRepos<T extends ScannedRepo>(repos: readonly T[]): T[] {
	return [...repos].sort(compareRepoEntries);
}

function canonicalDirectory(input: string): string | undefined {
	try {
		const resolved = fs.realpathSync.native(path.resolve(expandHomePath(input)));
		return fs.statSync(resolved).isDirectory() ? resolved : undefined;
	} catch {
		return undefined;
	}
}

function canonicalizeOrResolved(input: string): string {
	try {
		return fs.realpathSync.native(path.resolve(expandHomePath(input)));
	} catch {
		return path.resolve(expandHomePath(input));
	}
}

function scanRootSubdirectories(roots: readonly string[]): string[] {
	const candidates: string[] = [];
	for (const root of roots) {
		const directory = canonicalDirectory(root);
		if (!directory) {
			continue;
		}
		let entries: fs.Dirent[];
		try {
			entries = fs.readdirSync(directory, { withFileTypes: true });
		} catch {
			continue;
		}
		for (const entry of entries) {
			if (entry.name.startsWith('.')) {
				continue;
			}
			const candidate = path.join(directory, entry.name);
			try {
				if (!fs.statSync(candidate).isDirectory()) {
					continue;
				}
				if (fs.existsSync(path.join(candidate, '.git'))) {
					candidates.push(candidate);
				}
			} catch {
				// A broken link or unreadable subdirectory is simply not a repository.
			}
		}
	}
	return candidates;
}

function allowedRootSet(config: WebConfig, includeFavorites: boolean): Set<string> {
	const roots = new Set<string>();
	for (const candidate of scanRootSubdirectories(config.scanRoots)) {
		const canonical = canonicalDirectory(candidate);
		if (canonical) {
			roots.add(canonical);
		}
	}
	if (includeFavorites) {
		for (const favorite of config.favorites) {
			const canonical = canonicalDirectory(favorite);
			if (canonical) {
				roots.add(canonical);
			}
		}
	}
	return roots;
}

async function isGitRepositoryRoot(canonicalRoot: string): Promise<boolean> {
	try {
		const top = (await getGitRoot(canonicalRoot)).trim();
		return fs.realpathSync.native(top) === canonicalRoot;
	} catch {
		return false;
	}
}

async function requireCanonicalDirectory(input: unknown, label: string): Promise<string> {
	if (typeof input !== 'string' || input.trim().length === 0) {
		throw new RepoValidationError(400, `${label} is required.`);
	}
	const canonical = canonicalDirectory(input.trim());
	if (!canonical) {
		throw new RepoValidationError(400, `Repository path does not exist: ${input}`);
	}
	return canonical;
}

/** Resolves a client-supplied repo path only when it is a scanned or favorited Git root. */
export async function resolveRepo(config: WebConfig, input: unknown): Promise<string> {
	const canonical = await requireCanonicalDirectory(input, 'repo');
	if (!allowedRootSet(config, true).has(canonical)) {
		throw new RepoValidationError(403, `Repository is not in configured scan roots or favorites: ${String(input)}`);
	}
	if (!await isGitRepositoryRoot(canonical)) {
		throw new RepoValidationError(403, `Path is not a Git repository root: ${String(input)}`);
	}
	return canonical;
}

/** Favorites may only be added for repositories inside the configured scan roots. */
export async function resolveScannedRepo(config: WebConfig, input: unknown): Promise<string> {
	const canonical = await requireCanonicalDirectory(input, 'repo');
	const scanned = allowedRootSet(config, false);
	const favorites = new Set(config.favorites.map(canonicalizeOrResolved));
	if (!scanned.has(canonical) && !favorites.has(canonical)) {
		throw new RepoValidationError(403, `Repository is not in configured scan roots: ${String(input)}`);
	}
	if (!await isGitRepositoryRoot(canonical)) {
		throw new RepoValidationError(403, `Path is not a Git repository root: ${String(input)}`);
	}
	return canonical;
}

export async function listScannedRepos(config: WebConfig): Promise<ScannedRepo[]> {
	const favorites = new Set(config.favorites.map(canonicalizeOrResolved));
	const candidates = new Set<string>();
	for (const candidate of scanRootSubdirectories(config.scanRoots)) {
		const canonical = canonicalDirectory(candidate);
		if (canonical) {
			candidates.add(canonical);
		}
	}
	for (const favorite of config.favorites) {
		const canonical = canonicalDirectory(favorite);
		if (canonical) {
			candidates.add(canonical);
		}
	}
	const repos = await Promise.all([...candidates].map(async (root): Promise<ScannedRepo | undefined> => {
		if (!await isGitRepositoryRoot(root)) {
			return undefined;
		}
		return { root, name: path.basename(root), favorite: favorites.has(root) };
	}));
	return sortScannedRepos(repos.filter((repo): repo is ScannedRepo => repo !== undefined));
}

export async function summarizeRepo(repo: ScannedRepo): Promise<RepoSummary> {
	try {
		const commonDir = await getGitCommonDir(repo.root);
		const store = new ChangelistStore(repo.root, commonDir);
		store.load();
		const [branch, status] = await Promise.all([
			getCurrentBranch(repo.root).catch(() => null),
			getGitStatus(repo.root).catch(() => new Map<string, string>()),
		]);
		return {
			...repo,
			branch,
			changelistCount: store.getNames().length,
			changedCount: status.size,
		};
	} catch {
		return {
			...repo,
			branch: null,
			changelistCount: 0,
			changedCount: 0,
		};
	}
}

export async function summarizeRepos(repos: readonly ScannedRepo[]): Promise<RepoSummary[]> {
	const summaries = await Promise.all(repos.map(summarizeRepo));
	return sortScannedRepos(summaries);
}

export async function listRepoSummaries(config: WebConfig): Promise<RepoSummary[]> {
	return summarizeRepos(await listScannedRepos(config));
}
