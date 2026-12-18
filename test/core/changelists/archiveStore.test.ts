import { execFileSync } from 'child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadArchiveFiles } from '../../../src/core/changelists/archiveFiles';
import { listArchiveEntries, listArchiveSummaries, resolveArchiveRemoteFromList } from '../../../src/core/changelists/archiveStore';
import { commitAll, createArchiveCommit, createTestRepo, TestRepo } from '../../helpers/gitRepo';

let repo: TestRepo | undefined;

beforeEach(() => {
	repo = undefined;
});

afterEach(() => {
	repo?.cleanup();
});

function gitInput(cwd: string, args: string[], input: string | Buffer): string {
	return execFileSync('git', args, { cwd, input, encoding: 'utf8' }).trim();
}

describe('archive branch model and file parsing', () => {
	it('derives A/M/D/R files, line stats and binary handling from the snapshot commit', async () => {
		repo = createTestRepo('git-cl-archive-store-');
		repo.write('mod.txt', 'one\ntwo\n');
		repo.write('del.txt', 'bye\n');
		repo.write('old.txt', 'alpha\nbeta\ngamma\n');
		repo.write('image.bin', Buffer.from([0, 1, 2, 3]));
		const parent = commitAll(repo, 'initial');
		const commit = createArchiveCommit(repo, 'snapshot', parent, {
			'mod.txt': { content: 'one\nchanged\n' },
			'new.txt': { content: 'new\n' },
			'del.txt': null,
			'old.txt': null,
			'renamed.txt': { content: 'alpha\nbeta\ngamma\n' },
			'image.bin': { content: Buffer.from([0, 9, 8, 7]) },
		});

		const files = await loadArchiveFiles(repo.root, commit);
		const byPath = new Map(files.map(file => [file.path, file]));
		expect(byPath.get('mod.txt')).toMatchObject({ status: 'M', lineStats: { additions: 1, deletions: 1 } });
		expect(byPath.get('new.txt')).toMatchObject({ status: 'A', lineStats: { additions: 1, deletions: 0 } });
		expect(byPath.get('del.txt')).toMatchObject({ status: 'D', lineStats: { additions: 0, deletions: 1 } });
		expect(byPath.get('renamed.txt')).toMatchObject({
			status: 'R',
			renamedFrom: 'old.txt',
		});
		expect(byPath.get('renamed.txt')?.lineStats).toBeDefined();
		expect(byPath.get('image.bin')).toMatchObject({ status: 'M' });
		expect(byPath.get('image.bin')?.lineStats).toBeUndefined();
		expect(byPath.has('old.txt')).toBe(false);

		const entries = await listArchiveEntries(repo.root);
		expect(entries).toHaveLength(1);
		expect(entries[0]).toMatchObject({
			name: 'snapshot',
			syncState: 'local',
			commitSha: commit,
			sourceBranch: 'main',
		});
		expect(entries[0].timestamp).not.toBe('');
		expect(entries[0].files.map(file => file.path)).toEqual([
			'del.txt',
			'image.bin',
			'mod.txt',
			'new.txt',
			'renamed.txt',
		]);
	});

	it('counts archive files for summaries without computing line stats', async () => {
		repo = createTestRepo('git-cl-archive-summary-');
		repo.write('a.txt', 'one\n');
		const parent = commitAll(repo, 'initial');
		const commit = createArchiveCommit(repo, 'snapshot', parent, {
			'a.txt': { content: 'one\nchanged\n' },
			'b.txt': { content: 'new\n' },
		});

		const files = await loadArchiveFiles(repo.root, commit, { lineStats: false });
		expect(files.map(file => file.path)).toEqual(['a.txt', 'b.txt']);
		expect(files.every(file => file.lineStats === undefined)).toBe(true);

		const summaries = await listArchiveSummaries(repo.root);
		expect(summaries).toEqual([expect.objectContaining({ name: 'snapshot', syncState: 'local', fileCount: 2 })]);
		expect('files' in summaries[0]).toBe(false);
	});

	it('treats an orphan archive commit as additions over the empty tree', async () => {
		repo = createTestRepo('git-cl-archive-orphan-');
		repo.write('seed.txt', 'seed\n');
		commitAll(repo, 'initial');
		const blob = gitInput(repo.root, ['hash-object', '-w', '--stdin'], 'orphan\n');
		const tree = gitInput(repo.root, ['mktree'], `100644 blob ${blob}\tonly.txt\n`);
		const commit = gitInput(
			repo.root,
			['commit-tree', tree, '-m', 'git-cl archive: orphan\n\nSource-Branch: main'],
			''
		);
		repo.git('update-ref', 'refs/heads/git-cl/orphan', commit);

		const files = await loadArchiveFiles(repo.root, commit);
		expect(files).toEqual([{ path: 'only.txt', status: 'A', lineStats: { additions: 1, deletions: 0 } }]);
		expect((await listArchiveEntries(repo.root)).map(entry => entry.name)).toEqual(['orphan']);
	});

	it('skips a malformed archive branch without hiding valid ones', async () => {
		repo = createTestRepo('git-cl-archive-broken-');
		repo.write('a.txt', 'base\n');
		const head = commitAll(repo, 'initial');
		createArchiveCommit(repo, 'good', head, { 'good.txt': { content: 'good\n' } });
		const brokenCommit = gitInput(
			repo.root,
			['hash-object', '-t', 'commit', '-w', '--stdin'],
			`tree ${'1'.repeat(40)}\nparent ${head}\nauthor Test <test@example.com> 1700000000 +0000\ncommitter Test <test@example.com> 1700000000 +0000\n\ngit-cl archive: broken\n`
		);
		repo.git('update-ref', 'refs/heads/git-cl/broken', brokenCommit);
		const errors: string[] = [];

		const entries = await listArchiveEntries(repo.root, undefined, message => errors.push(message));

		expect(entries.map(entry => entry.name)).toEqual(['good']);
		expect(errors.some(message => message.includes('broken'))).toBe(true);
	});

	it('resolves origin first, then a sole remote, otherwise none', () => {
		expect(resolveArchiveRemoteFromList([])).toBeUndefined();
		expect(resolveArchiveRemoteFromList(['upstream'])).toBe('upstream');
		expect(resolveArchiveRemoteFromList(['upstream', 'origin'])).toBe('origin');
		expect(resolveArchiveRemoteFromList(['upstream', 'fork'])).toBeUndefined();
	});
});
