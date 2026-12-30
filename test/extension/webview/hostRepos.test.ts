import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { RepoValidationError } from '../../../src/server/repos';
import { resolveKnownRepo } from '../../../src/extension/webview/hostRepos';
import type { RepoRef } from '../../../src/extension/workspace/workspaceRepos';

const temps: string[] = [];

function tempDir(prefix: string): string {
	const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
	temps.push(dir);
	return dir;
}

function repoRef(root: string, label = path.basename(root)): RepoRef {
	return { root, commonDir: path.join(root, '.git'), gitDir: path.join(root, '.git'), label };
}

afterEach(() => {
	while (temps.length > 0) {
		fs.rmSync(temps.pop()!, { recursive: true, force: true });
	}
});

describe('resolveKnownRepo', () => {
	it('accepts an existing workspace repository and returns its canonical root', () => {
		const parent = tempDir('git-cl-host-repo-');
		const root = path.join(parent, 'repo');
		fs.mkdirSync(root);
		const repos = [repoRef(root)];
		expect(resolveKnownRepo(repos, root)).toBe(fs.realpathSync(root));
		expect(resolveKnownRepo(repos, ` ${root}/ `)).toBe(fs.realpathSync(root));
	});

	it('rejects missing, empty and non-string input with 400', () => {
		const repos = [repoRef(tempDir('git-cl-host-known-'))];
		for (const input of ['', '   ', undefined, 42]) {
			expect(() => resolveKnownRepo(repos, input)).toThrow(RepoValidationError);
			try {
				resolveKnownRepo(repos, input);
			} catch (error) {
				expect((error as RepoValidationError).status).toBe(400);
			}
		}
	});

	it('rejects existing directories that are not workspace repositories with 403', () => {
		const known = tempDir('git-cl-host-known-');
		const other = tempDir('git-cl-host-other-');
		expect(() => resolveKnownRepo([repoRef(known)], other)).toThrow(RepoValidationError);
		try {
			resolveKnownRepo([repoRef(known)], other);
		} catch (error) {
			expect((error as RepoValidationError).status).toBe(403);
		}
	});
});
