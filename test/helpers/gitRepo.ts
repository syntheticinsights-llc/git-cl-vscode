import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

export interface TestRepo {
	readonly root: string;
	git(...args: string[]): string;
	write(file: string, content: string | Buffer, mode?: number): void;
	remove(file: string): void;
	exists(file: string): boolean;
	read(file: string): string;
	cleanup(): void;
}

export function createTestRepo(prefix: string): TestRepo {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	const git = (...args: string[]): string =>
		execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 50 * 1024 * 1024 });
	git('init', '-q');
	git('symbolic-ref', 'HEAD', 'refs/heads/main');
	git('config', 'user.email', 'test@example.com');
	git('config', 'user.name', 'Test User');
	const write = (file: string, content: string | Buffer, mode?: number): void => {
		const fullPath = path.join(root, file);
		fs.mkdirSync(path.dirname(fullPath), { recursive: true });
		fs.writeFileSync(fullPath, content);
		if (mode !== undefined) {
			fs.chmodSync(fullPath, mode);
		}
	};
	return {
		root,
		git,
		write,
		remove: file => fs.rmSync(path.join(root, file), { recursive: true, force: true }),
		exists: file => fs.existsSync(path.join(root, file)),
		read: file => fs.readFileSync(path.join(root, file), 'utf8'),
		cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
	};
}

export function commitAll(repo: TestRepo, message = 'commit'): string {
	repo.git('add', '-A');
	repo.git('commit', '-q', '-m', message);
	return repo.git('rev-parse', 'HEAD').trim();
}

export type SnapshotChange = { content: string | Buffer; mode?: string } | null;

/** Creates a single-parent git-cl archive commit directly with plumbing for focused core tests. */
export function createArchiveCommit(
	repo: TestRepo,
	name: string,
	parent: string,
	changes: Record<string, SnapshotChange>,
	sourceBranch = 'main'
): string {
	const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'git-cl-test-index-'));
	const env = { ...process.env, GIT_INDEX_FILE: path.join(tempDir, 'index') };
	const gitWithIndex = (...args: string[]): string =>
		execFileSync('git', args, { cwd: repo.root, encoding: 'utf8', env, maxBuffer: 50 * 1024 * 1024 });
	try {
		gitWithIndex('read-tree', parent);
		for (const [filePath, change] of Object.entries(changes)) {
			if (change === null) {
				gitWithIndex('--literal-pathspecs', 'rm', '--cached', '-f', '--ignore-unmatch', '-q', '--', filePath);
				continue;
			}
			const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], {
				cwd: repo.root,
				input: change.content,
				env,
			}).toString('utf8').trim();
			gitWithIndex('update-index', '--add', '--cacheinfo', change.mode ?? '100644', blob, filePath);
		}
		const tree = gitWithIndex('write-tree').trim();
		const message = `git-cl archive: ${name}\n\nSource-Branch: ${sourceBranch}`;
		const commit = repo.git('commit-tree', tree, '-p', parent, '-m', message).trim();
		repo.git('update-ref', `refs/heads/git-cl/${name}`, commit);
		return commit;
	} finally {
		fs.rmSync(tempDir, { recursive: true, force: true });
	}
}

export interface BareRemote {
	readonly path: string;
	cleanup(): void;
}

export function createBareRemote(prefix: string): BareRemote {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	execFileSync('git', ['init', '--bare', '-q', dir]);
	return {
		path: dir,
		cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
	};
}
