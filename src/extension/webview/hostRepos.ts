import * as fs from 'fs';
import * as path from 'path';
import { RepoValidationError } from '../../server/repos';
import type { RepoRef } from '../workspace/workspaceRepos';

function canonicalDirectory(input: string): string | undefined {
	try {
		const resolved = fs.realpathSync.native(path.resolve(input));
		return fs.statSync(resolved).isDirectory() ? resolved : undefined;
	} catch {
		return undefined;
	}
}

function canonicalRootOf(root: string): string {
	return canonicalDirectory(root) ?? path.resolve(root);
}

/**
 * Resolves a panel-supplied repository root against the repositories VS Code sees.
 * Only existing workspace repositories are accepted, mirroring the HTTP host's scan-root boundary.
 */
export function resolveKnownRepo(knownRepos: readonly RepoRef[], input: unknown): string {
	if (typeof input !== 'string' || input.trim().length === 0) {
		throw new RepoValidationError(400, 'repo is required.');
	}
	const canonical = canonicalDirectory(input.trim());
	if (!canonical) {
		throw new RepoValidationError(400, `Repository path does not exist: ${String(input)}`);
	}
	for (const repo of knownRepos) {
		if (canonicalRootOf(repo.root) === canonical) {
			return repo.root;
		}
	}
	throw new RepoValidationError(403, `Repository is not a workspace repository: ${String(input)}`);
}
