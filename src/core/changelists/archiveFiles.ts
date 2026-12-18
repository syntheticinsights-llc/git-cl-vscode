import { parseNumstatZ, runGit, runGitProcess } from '../git/gitUtils';

export const EMPTY_TREE_SHA = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

export type ArchiveFileStatus = 'A' | 'M' | 'D' | 'R';

export interface ArchiveLineStats {
	additions: number;
	deletions: number;
}

/** One file changed by an archive commit relative to its parent. */
export interface ArchiveFileEntry {
	path: string;
	renamedFrom?: string;
	status: ArchiveFileStatus;
	lineStats?: ArchiveLineStats;
}

/** Returns the commit's first parent, or undefined when the commit is a root commit. */
export async function getArchiveParent(gitRoot: string, commitSha: string): Promise<string | undefined> {
	const result = await runGitProcess(gitRoot, ['rev-parse', '--verify', '--quiet', `${commitSha}^`]);
	if (result.code !== 0) {
		return undefined;
	}
	const parent = result.stdout.toString('utf8').trim();
	return parent || undefined;
}

/** The base an archive diff is computed against; a root commit uses Git's empty tree. */
export async function getArchiveBaseCommit(gitRoot: string, commitSha: string): Promise<string> {
	return (await getArchiveParent(gitRoot, commitSha)) ?? EMPTY_TREE_SHA;
}

/**
 * Reads the file list of an archive commit from <parent>..<commit>. The parent
 * is the only Git truth for added, modified, deleted and renamed files, so an
 * archived file list needs no sidecar JSON.
 */
export async function loadArchiveFiles(
	gitRoot: string,
	commitSha: string,
	options: { lineStats?: boolean } = {}
): Promise<ArchiveFileEntry[]> {
	const parent = await getArchiveBaseCommit(gitRoot, commitSha);
	const [nameStatus, numstat] = await Promise.all([
		runGit(gitRoot, ['diff', '--name-status', '-z', '--find-renames', parent, commitSha]),
		options.lineStats === false
			? Promise.resolve('')
			: runGit(gitRoot, ['diff', '--numstat', '-z', '--find-renames', parent, commitSha]),
	]);
	const statsByPath = parseNumstatZ(numstat);
	const entries: ArchiveFileEntry[] = [];
	const fields = splitNul(nameStatus);
	for (let index = 0; index < fields.length;) {
		const token = fields[index++];
		if (!token) {
			continue;
		}
		const code = token[0];
		if (code === 'R' || code === 'C') {
			const oldPath = fields[index++];
			const newPath = fields[index++];
			if (!oldPath || !newPath) {
				continue;
			}
			entries.push({
				path: newPath,
				status: code === 'R' ? 'R' : 'A',
				...(code === 'R' ? { renamedFrom: oldPath } : {}),
				lineStats: statsByPath.get(newPath),
			});
			continue;
		}
		const filePath = fields[index++];
		if (!filePath) {
			continue;
		}
		const status: ArchiveFileStatus = code === 'A' ? 'A' : code === 'D' ? 'D' : 'M';
		entries.push({ path: filePath, status, lineStats: statsByPath.get(filePath) });
	}
	return entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** All changelist paths an archive file covers, including the old side of a rename. */
export function archiveRestoredPaths(files: readonly ArchiveFileEntry[]): string[] {
	const paths = new Set<string>();
	for (const file of files) {
		paths.add(file.path);
		if (file.renamedFrom) {
			paths.add(file.renamedFrom);
		}
	}
	return [...paths];
}

function splitNul(output: string): string[] {
	const fields = output.split('\0');
	if (fields.length > 0 && fields[fields.length - 1] === '') {
		fields.pop();
	}
	return fields;
}


