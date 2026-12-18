import { runGit } from '../git/gitUtils';
import { ArchiveFileEntry, loadArchiveFiles } from './archiveFiles';

export const ARCHIVE_BRANCH_PREFIX = 'git-cl/';

export type ArchiveSyncState = 'local' | 'synced' | 'remote' | 'diverged';

export interface ArchiveEntry {
	name: string;
	syncState: ArchiveSyncState;
	commitSha: string;
	sourceBranch?: string;
	timestamp: string;
	files: ArchiveFileEntry[];
	remote?: string;
	localSha?: string;
	remoteSha?: string;
}

export interface ArchiveRefInfo {
	ref: string;
	sha: string;
	timestamp: string;
	message: string;
	sourceBranch?: string;
}

export interface ArchiveRefSet {
	readonly remotes: string[];
	readonly local: ReadonlyMap<string, ArchiveRefInfo>;
	/** Remote name → archive name → remote-tracking ref. */
	readonly remote: ReadonlyMap<string, ReadonlyMap<string, ArchiveRefInfo>>;
}

const REF_FORMAT = '%(refname)%00%(objectname)%00%(committerdate:iso-strict)%00%(contents)%1e';

/** Caches immutable archive file lists by repository and commit. */
export class ArchiveSnapshotCache {
	private readonly snapshots = new Map<string, ArchiveFileEntry[]>();

	async get(gitRoot: string, commitSha: string): Promise<ArchiveFileEntry[]> {
		const key = `${gitRoot}\u0000${commitSha}`;
		const cached = this.snapshots.get(key);
		if (cached) {
			return cached;
		}
		const files = await loadArchiveFiles(gitRoot, commitSha);
		this.snapshots.set(key, files);
		return files;
	}

	clear(): void {
		this.snapshots.clear();
	}
}

/** Reads local and remote-tracking refs under git-cl/, ignoring unrelated refs. */
export async function readArchiveRefSet(gitRoot: string): Promise<ArchiveRefSet> {
	const remoteOutput = await runGit(gitRoot, ['remote']);
	const remotes = remoteOutput.split('\n').map(line => line.trim()).filter(Boolean);
	const patterns = [
		`refs/heads/${ARCHIVE_BRANCH_PREFIX}`,
		...remotes.map(remote => `refs/remotes/${remote}/${ARCHIVE_BRANCH_PREFIX}`),
	];
	const refOutput = await runGit(gitRoot, ['for-each-ref', `--format=${REF_FORMAT}`, ...patterns]);
	const byLength = [...remotes].sort((a, b) => b.length - a.length);
	const local = new Map<string, ArchiveRefInfo>();
	const remote = new Map<string, Map<string, ArchiveRefInfo>>();
	for (const record of refOutput.split('\x1e')) {
		const clean = record.startsWith('\n') ? record.slice(1) : record;
		if (!clean) {
			continue;
		}
		const fields = clean.split('\0');
		if (fields.length < 4) {
			continue;
		}
		const ref = fields[0];
		const sha = fields[1];
		const timestamp = fields[2];
		const message = fields[3];
		const sourceBranch = parseSourceBranch(message);
		const info: ArchiveRefInfo = { ref, sha, timestamp, message, sourceBranch };
		if (ref.startsWith(`refs/heads/${ARCHIVE_BRANCH_PREFIX}`)) {
			const name = ref.slice(`refs/heads/${ARCHIVE_BRANCH_PREFIX}`.length);
			if (name) {
				local.set(name, info);
			}
			continue;
		}
		const remoteRef = parseRemoteRef(ref, byLength);
		if (!remoteRef) {
			continue;
		}
		const refsForRemote = remote.get(remoteRef.remote) ?? new Map<string, ArchiveRefInfo>();
		refsForRemote.set(remoteRef.name, info);
		remote.set(remoteRef.remote, refsForRemote);
	}
	return { remotes, local, remote };
}

/** origin wins; otherwise a sole remote is used; no unique choice means local-only. */
export function resolveArchiveRemoteFromList(remotes: readonly string[]): string | undefined {
	if (remotes.includes('origin')) {
		return 'origin';
	}
	return remotes.length === 1 ? remotes[0] : undefined;
}

export async function resolveArchiveRemote(gitRoot: string): Promise<string | undefined> {
	const output = await runGit(gitRoot, ['remote']);
	const remotes = output.split('\n').map(line => line.trim()).filter(Boolean);
	return resolveArchiveRemoteFromList(remotes);
}

/** True when git-cl/<name> exists locally or as any remote-tracking branch. */
export async function archiveNameExists(gitRoot: string, name: string): Promise<boolean> {
	const refs = await readArchiveRefSet(gitRoot);
	if (refs.local.has(name)) {
		return true;
	}
	for (const remoteRefs of refs.remote.values()) {
		if (remoteRefs.has(name)) {
			return true;
		}
	}
	return false;
}

/** Next free suggestion for a conflicting archive name, e.g. foo → foo-2. */
export async function suggestArchiveName(gitRoot: string, base: string): Promise<string> {
	const refs = await readArchiveRefSet(gitRoot);
	const occupied = new Set<string>(refs.local.keys());
	for (const remoteRefs of refs.remote.values()) {
		for (const name of remoteRefs.keys()) {
			occupied.add(name);
		}
	}
	let suffix = 2;
	for (;;) {
		const candidate = `${base}-${suffix}`;
		if (!occupied.has(candidate)) {
			return candidate;
		}
		suffix++;
	}
}

/** Builds archive entries from refs; a broken branch is logged and skipped without hiding others. */
export async function listArchiveEntries(
	gitRoot: string,
	cache: ArchiveSnapshotCache = new ArchiveSnapshotCache(),
	onError?: (message: string) => void
): Promise<ArchiveEntry[]> {
	const refs = await readArchiveRefSet(gitRoot);
	const resolvedRemote = resolveArchiveRemoteFromList(refs.remotes);
	const remoteRefs = resolvedRemote ? refs.remote.get(resolvedRemote) : undefined;
	const names = new Set<string>([...refs.local.keys(), ...(remoteRefs?.keys() ?? [])]);
	const entries: ArchiveEntry[] = [];
	for (const name of [...names].sort(compareCodeUnits)) {
		try {
			const entry = await buildArchiveEntry(gitRoot, name, refs.local.get(name), remoteRefs?.get(name), resolvedRemote, cache);
			if (entry) {
				entries.push(entry);
			}
		} catch (error: unknown) {
			onError?.(`Skipping archive "${name}": ${errorMessage(error)}`);
		}
	}
	return entries;
}

export async function findArchiveEntry(
	gitRoot: string,
	name: string,
	cache: ArchiveSnapshotCache = new ArchiveSnapshotCache()
): Promise<ArchiveEntry | undefined> {
	const refs = await readArchiveRefSet(gitRoot);
	const resolvedRemote = resolveArchiveRemoteFromList(refs.remotes);
	const remoteRefs = resolvedRemote ? refs.remote.get(resolvedRemote) : undefined;
	return buildArchiveEntry(gitRoot, name, refs.local.get(name), remoteRefs?.get(name), resolvedRemote, cache);
}

export interface ArchiveSummary {
	name: string;
	syncState: ArchiveSyncState;
	timestamp: string;
	fileCount: number;
}

/** Lightweight archive list for CLI status: only counts files, without numstat. */
export async function listArchiveSummaries(
	gitRoot: string,
	onError?: (message: string) => void
): Promise<ArchiveSummary[]> {
	const refs = await readArchiveRefSet(gitRoot);
	const resolvedRemote = resolveArchiveRemoteFromList(refs.remotes);
	const remoteRefs = resolvedRemote ? refs.remote.get(resolvedRemote) : undefined;
	const names = new Set<string>([...refs.local.keys(), ...(remoteRefs?.keys() ?? [])]);
	const summaries: ArchiveSummary[] = [];
	for (const name of [...names].sort(compareCodeUnits)) {
		try {
			const summary = await buildArchiveSummary(gitRoot, name, refs.local.get(name), remoteRefs?.get(name));
			if (summary) {
				summaries.push(summary);
			}
		} catch (error: unknown) {
			onError?.(`Skipping archive "${name}": ${errorMessage(error)}`);
		}
	}
	return summaries;
}

async function buildArchiveSummary(
	gitRoot: string,
	name: string,
	local: ArchiveRefInfo | undefined,
	remote: ArchiveRefInfo | undefined
): Promise<ArchiveSummary | undefined> {
	if (!local && !remote) {
		return undefined;
	}
	const target = local ?? remote!;
	const files = await loadArchiveFiles(gitRoot, target.sha, { lineStats: false });
	return {
		name,
		syncState: classifySyncState(local, remote),
		timestamp: target.timestamp,
		fileCount: files.length,
	};
}

function classifySyncState(local: ArchiveRefInfo | undefined, remote: ArchiveRefInfo | undefined): ArchiveSyncState {
	if (local && remote) {
		return local.sha === remote.sha ? 'synced' : 'diverged';
	}
	return local ? 'local' : 'remote';
}

async function buildArchiveEntry(
	gitRoot: string,
	name: string,
	local: ArchiveRefInfo | undefined,
	remote: ArchiveRefInfo | undefined,
	resolvedRemote: string | undefined,
	cache: ArchiveSnapshotCache
): Promise<ArchiveEntry | undefined> {
	if (!local && !remote) {
		return undefined;
	}
	const target = local ?? remote!;
	const files = await cache.get(gitRoot, target.sha);
	const entry: ArchiveEntry = {
		name,
		syncState: classifySyncState(local, remote),
		commitSha: target.sha,
		timestamp: target.timestamp,
		files,
	};
	if (target.sourceBranch) {
		entry.sourceBranch = target.sourceBranch;
	}
	if (resolvedRemote && remote) {
		entry.remote = resolvedRemote;
	}
	if (local) {
		entry.localSha = local.sha;
	}
	if (remote) {
		entry.remoteSha = remote.sha;
	}
	return entry;
}

function parseRemoteRef(
	ref: string,
	remotesByLength: readonly string[]
): { remote: string; name: string } | undefined {
	for (const remote of remotesByLength) {
		const prefix = `refs/remotes/${remote}/${ARCHIVE_BRANCH_PREFIX}`;
		if (ref.startsWith(prefix)) {
			const name = ref.slice(prefix.length);
			return name ? { remote, name } : undefined;
		}
	}
	return undefined;
}

function parseSourceBranch(message: string): string | undefined {
	const match = /^Source-Branch:\s*(.+)$/mi.exec(message);
	return match?.[1]?.trim() || undefined;
}

function compareCodeUnits(a: string, b: string): number {
	return a === b ? 0 : a < b ? -1 : 1;
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
