import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as childProcess from 'child_process';
import {
	getGitRoot,
	getGitStatus,
	getGitStatusSnapshot,
	parsePorcelainStatus,
	gitAdd,
	gitReset,
	gitCheckout,
	getHeadFiles,
	gitRemoveFromIndex,
	gitCommit,
	gitDiff,
	gitStashPush,
	gitStashDrop,
	gitStashPop,
	gitStashList,
	getWorkingTreeLineStats,
	getCurrentBranch,
	gitCheckoutBranch,
	gitBranchExists,
	gitCheckoutExistingBranch,
} from '../../../src/core/git/gitUtils';

// Mock child_process.execFile
vi.mock('child_process', () => ({
	execFile: vi.fn(),
}));

const mockedExecFile = vi.mocked(childProcess.execFile);

/** Helper to set up execFile mock to succeed with given stdout */
function mockExecSuccess(stdout: string) {
	mockedExecFile.mockImplementation((_cmd, _args, _opts, callback) => {
		(callback as Function)(null, stdout, '');
		return {} as any;
	});
}

/** Helper to set up execFile mock to fail with given error */
function mockExecError(message: string) {
	mockedExecFile.mockImplementation((_cmd, _args, _opts, callback) => {
		const error = new Error(message);
		(callback as Function)(error, '', message);
		return {} as any;
	});
}

beforeEach(() => {
	vi.clearAllMocks();
});

// ── getGitRoot ──────────────────────────────────────────────────────────────

describe('getGitRoot', () => {
	it('returns trimmed git root path', async () => {
		mockExecSuccess('/home/user/project\n');
		const root = await getGitRoot('/home/user/project/src');
		expect(root).toBe('/home/user/project');
		expect(mockedExecFile).toHaveBeenCalledWith(
			'git',
			['rev-parse', '--show-toplevel'],
			expect.objectContaining({ cwd: '/home/user/project/src' }),
			expect.any(Function)
		);
	});

	it('rejects on git error', async () => {
		mockExecError('not a git repository');
		await expect(getGitRoot('/tmp')).rejects.toThrow('git rev-parse failed');
	});
});

// ── getGitStatus ────────────────────────────────────────────────────────────

/** Builds `git status --porcelain -z` output from entries. */
function z(...entries: string[]): string {
	return entries.map(e => `${e}\0`).join('');
}

describe('getGitStatus', () => {
	it('parses every status code and keeps paths with spaces and non-ASCII characters verbatim', async () => {
		mockExecSuccess(z(
			' M unstaged-mod.ts',
			'M  staged-mod.ts',
			'MM mixed-mod.ts',
			'AM added-then-modified.ts',
			' D unstaged-del.ts',
			'D  staged-del.ts',
			'?? untracked.ts',
			' M d/中文 文件.txt',
			' A intent-to-add.ts',
			' M dir/a -> b.ts',
		));
		const status = await getGitStatus('/project');
		expect(mockedExecFile).toHaveBeenCalledWith(
			'git',
			['--no-optional-locks', 'status', '--porcelain', '-z', '--untracked-files=all'],
			expect.anything(),
			expect.any(Function)
		);
		expect(Object.fromEntries(status)).toEqual({
			'unstaged-mod.ts': ' M',
			'staged-mod.ts': 'M ',
			'mixed-mod.ts': 'MM',
			'added-then-modified.ts': 'AM',
			'unstaged-del.ts': ' D',
			'staged-del.ts': 'D ',
			'untracked.ts': '??',
			'd/中文 文件.txt': ' M',
			'intent-to-add.ts': ' A',
			'dir/a -> b.ts': ' M',
		});
	});

	it('leaves untracked files out when asked', async () => {
		mockExecSuccess(z(' M tracked.ts'));
		await getGitStatusSnapshot('/project', { untrackedFiles: 'no' });
		expect(mockedExecFile).toHaveBeenCalledWith(
			'git',
			['--no-optional-locks', 'status', '--porcelain', '-z', '--untracked-files=no'],
			expect.anything(),
			expect.any(Function)
		);
	});

	it('returns empty map for clean repo', async () => {
		mockExecSuccess('');
		const status = await getGitStatus('/project');
		expect(status.size).toBe(0);
	});
});

describe('parsePorcelainStatus', () => {
	it('splits renames into an add and a delete, matching --no-renames, and records the pairing', () => {
		const { status, renames } = parsePorcelainStatus(z(' R a2.txt', 'a.txt', 'RM b2.txt', 'b.txt', ' M c.txt'));

		expect(Object.fromEntries(status)).toEqual({
			'a2.txt': ' A',
			'a.txt': ' D',
			'b2.txt': 'AM',
			'b.txt': 'D ',
			'c.txt': ' M',
		});
		expect(Object.fromEntries(renames)).toEqual({ 'a2.txt': 'a.txt', 'b2.txt': 'b.txt' });
	});

	it('treats a copy as an add and leaves the source untouched', () => {
		const { status, renames } = parsePorcelainStatus(z('C  copy.txt', 'source.txt'));

		expect(Object.fromEntries(status)).toEqual({ 'copy.txt': 'A ' });
		expect(renames.size).toBe(0);
	});
});

// ── gitAdd ──────────────────────────────────────────────────────────────────

describe('gitAdd', () => {
	it('calls git add with file list', async () => {
		mockExecSuccess('');
		await gitAdd(['a.ts', 'b.ts'], '/project');
		expect(mockedExecFile).toHaveBeenCalledWith(
			'git',
			['add', '--', 'a.ts', 'b.ts'],
			expect.objectContaining({ cwd: '/project' }),
			expect.any(Function)
		);
	});

	it('does nothing for empty file list', async () => {
		await gitAdd([], '/project');
		expect(mockedExecFile).not.toHaveBeenCalled();
	});

	it('rejects on git error', async () => {
		mockExecError('fatal: pathspec did not match');
		await expect(gitAdd(['nonexistent.ts'], '/project')).rejects.toThrow('git add failed');
	});
});

// ── gitReset ────────────────────────────────────────────────────────────────

describe('gitReset', () => {
	it('calls git reset HEAD with file list', async () => {
		mockExecSuccess('');
		await gitReset(['a.ts'], '/project');
		expect(mockedExecFile).toHaveBeenCalledWith(
			'git',
			['reset', 'HEAD', '--', 'a.ts'],
			expect.objectContaining({ cwd: '/project' }),
			expect.any(Function)
		);
	});

	it('does nothing for empty file list', async () => {
		await gitReset([], '/project');
		expect(mockedExecFile).not.toHaveBeenCalled();
	});

	it('rejects on git error', async () => {
		mockExecError('fatal: ambiguous argument');
		await expect(gitReset(['nonexistent.ts'], '/project')).rejects.toThrow('git reset failed');
	});
});

// ── gitCheckout ─────────────────────────────────────────────────────────────

describe('gitCheckout', () => {
	it('calls git checkout HEAD with file list', async () => {
		mockExecSuccess('');
		await gitCheckout(['a.ts'], '/project');
		expect(mockedExecFile).toHaveBeenCalledWith(
			'git',
			['checkout', 'HEAD', '--', 'a.ts'],
			expect.objectContaining({ cwd: '/project' }),
			expect.any(Function)
		);
	});

	it('does nothing for empty file list', async () => {
		await gitCheckout([], '/project');
		expect(mockedExecFile).not.toHaveBeenCalled();
	});

	it('rejects on git error', async () => {
		mockExecError('error: pathspec did not match');
		await expect(gitCheckout(['nonexistent.ts'], '/project')).rejects.toThrow('git checkout failed');
	});
});

// ── getHeadFiles ────────────────────────────────────────────────────────────

describe('getHeadFiles', () => {
	it('returns the subset of paths present in HEAD', async () => {
		mockExecSuccess('a.ts\0dir/b.ts\0');
		const result = await getHeadFiles(['a.ts', 'dir/b.ts', 'new.ts'], '/project');
		expect(result).toEqual(new Set(['a.ts', 'dir/b.ts']));
		expect(mockedExecFile).toHaveBeenCalledWith(
			'git',
			['--no-optional-locks', 'ls-tree', '-r', '--name-only', '-z', 'HEAD', '--', 'a.ts', 'dir/b.ts', 'new.ts'],
			expect.objectContaining({ cwd: '/project' }),
			expect.any(Function)
		);
	});

	it('returns empty set when HEAD is unborn', async () => {
		mockExecError('fatal: Not a valid object name HEAD');
		expect(await getHeadFiles(['a.ts'], '/project')).toEqual(new Set());
	});

	it('does nothing for empty file list', async () => {
		expect(await getHeadFiles([], '/project')).toEqual(new Set());
		expect(mockedExecFile).not.toHaveBeenCalled();
	});
});

// ── gitRemoveFromIndex ──────────────────────────────────────────────────────

describe('gitRemoveFromIndex', () => {
	it('removes paths from the index without touching the working tree', async () => {
		mockExecSuccess('');
		await gitRemoveFromIndex(['new.ts', 'intent.ts'], '/project');
		expect(mockedExecFile).toHaveBeenCalledWith(
			'git',
			['rm', '--cached', '-f', '--ignore-unmatch', '--', 'new.ts', 'intent.ts'],
			expect.objectContaining({ cwd: '/project' }),
			expect.any(Function)
		);
	});

	it('does nothing for empty file list', async () => {
		await gitRemoveFromIndex([], '/project');
		expect(mockedExecFile).not.toHaveBeenCalled();
	});
});

// ── gitCommit ───────────────────────────────────────────────────────────────

describe('gitCommit', () => {
	it('stages files and commits', async () => {
		mockExecSuccess('');
		await gitCommit(['a.ts'], 'fix bug', '/project');
		// First call: git add
		expect(mockedExecFile).toHaveBeenCalledWith(
			'git',
			['add', '--', 'a.ts'],
			expect.objectContaining({ cwd: '/project' }),
			expect.any(Function)
		);
		// Second call: git commit
		expect(mockedExecFile).toHaveBeenCalledWith(
			'git',
			['commit', '-m', 'fix bug'],
			expect.objectContaining({ cwd: '/project' }),
			expect.any(Function)
		);
	});

	it('rejects with empty files', async () => {
		await expect(gitCommit([], 'msg', '/project')).rejects.toThrow('No files');
	});

	it('rejects with empty message', async () => {
		await expect(gitCommit(['a.ts'], '', '/project')).rejects.toThrow('empty');
	});

	it('rejects with whitespace-only message', async () => {
		await expect(gitCommit(['a.ts'], '   ', '/project')).rejects.toThrow('empty');
	});
});

// ── gitDiff ─────────────────────────────────────────────────────────────────

describe('gitDiff', () => {
	it('calls git diff with files', async () => {
		mockExecSuccess('diff output');
		const result = await gitDiff(['a.ts'], '/project');
		expect(result).toBe('diff output');
		expect(mockedExecFile).toHaveBeenCalledWith(
			'git',
			['diff', '--', 'a.ts'],
			expect.objectContaining({ cwd: '/project' }),
			expect.any(Function)
		);
	});

	it('passes --staged flag when requested', async () => {
		mockExecSuccess('');
		await gitDiff(['a.ts'], '/project', { staged: true });
		expect(mockedExecFile).toHaveBeenCalledWith(
			'git',
			['diff', '--staged', '--', 'a.ts'],
			expect.objectContaining({ cwd: '/project' }),
			expect.any(Function)
		);
	});

	it('works with no files', async () => {
		mockExecSuccess('');
		await gitDiff([], '/project');
		expect(mockedExecFile).toHaveBeenCalledWith(
			'git',
			['diff'],
			expect.objectContaining({ cwd: '/project' }),
			expect.any(Function)
		);
	});
});

// ── gitStashPush ────────────────────────────────────────────────────────────

describe('gitStashPush', () => {
	it('calls git stash push with message', async () => {
		mockExecSuccess('');
		await gitStashPush('my-stash', '/project');
		expect(mockedExecFile).toHaveBeenCalledWith(
			'git',
			['stash', 'push', '-m', 'my-stash'],
			expect.objectContaining({ cwd: '/project' }),
			expect.any(Function)
		);
	});

	it('includes files when specified', async () => {
		mockExecSuccess('');
		await gitStashPush('msg', '/project', ['a.ts', 'b.ts']);
		expect(mockedExecFile).toHaveBeenCalledWith(
			'git',
			['stash', 'push', '-m', 'msg', '--', 'a.ts', 'b.ts'],
			expect.objectContaining({ cwd: '/project' }),
			expect.any(Function)
		);
	});

	it('adds --include-untracked when requested', async () => {
		mockExecSuccess('');
		await gitStashPush('msg', '/project', ['a.ts'], { includeUntracked: true });
		expect(mockedExecFile).toHaveBeenCalledWith(
			'git',
			['stash', 'push', '-m', 'msg', '--include-untracked', '--', 'a.ts'],
			expect.objectContaining({ cwd: '/project' }),
			expect.any(Function)
		);
	});
});

// ── gitStashDrop ────────────────────────────────────────────────────────────

describe('gitStashDrop', () => {
	it('calls git stash drop with ref', async () => {
		mockExecSuccess('');
		await gitStashDrop('stash@{0}', '/project');
		expect(mockedExecFile).toHaveBeenCalledWith(
			'git',
			['stash', 'drop', 'stash@{0}'],
			expect.objectContaining({ cwd: '/project' }),
			expect.any(Function)
		);
	});
});

// ── gitStashPop ─────────────────────────────────────────────────────────────

describe('gitStashPop', () => {
	it('calls git stash pop with ref', async () => {
		mockExecSuccess('');
		await gitStashPop('stash@{1}', '/project');
		expect(mockedExecFile).toHaveBeenCalledWith(
			'git',
			['stash', 'pop', 'stash@{1}'],
			expect.objectContaining({ cwd: '/project' }),
			expect.any(Function)
		);
	});
});

// ── gitStashList ────────────────────────────────────────────────────────────

describe('gitStashList', () => {
	it('parses stash list entries', async () => {
		mockExecSuccess(
			'stash@{0}: On main: git-cl-stash:feature:2026-01-01\n' +
			'stash@{1}: On main: some other stash\n'
		);
		const entries = await gitStashList('/project');
		expect(entries).toEqual([
			{ ref: 'stash@{0}', message: 'On main: git-cl-stash:feature:2026-01-01' },
			{ ref: 'stash@{1}', message: 'On main: some other stash' },
		]);
	});

	it('returns empty array for no stashes', async () => {
		mockExecSuccess('');
		const entries = await gitStashList('/project');
		expect(entries).toEqual([]);
	});

	it('returns empty array on error', async () => {
		mockExecError('fatal: no stash entries');
		const entries = await gitStashList('/project');
		expect(entries).toEqual([]);
	});
});

// ── getCurrentBranch ────────────────────────────────────────────────────────

describe('getCurrentBranch', () => {
	it('returns branch name', async () => {
		mockExecSuccess('main\n');
		const branch = await getCurrentBranch('/project');
		expect(branch).toBe('main');
	});

	it('returns null in detached HEAD state', async () => {
		mockExecError('fatal: ref HEAD is not a symbolic ref');
		const branch = await getCurrentBranch('/project');
		expect(branch).toBeNull();
	});

	it('returns null for empty output', async () => {
		mockExecSuccess('');
		const branch = await getCurrentBranch('/project');
		expect(branch).toBeNull();
	});
});

// ── gitCheckoutBranch ───────────────────────────────────────────────────────

describe('gitCheckoutBranch', () => {
	it('creates and switches to new branch', async () => {
		mockExecSuccess('');
		await gitCheckoutBranch('feature', '/project');
		expect(mockedExecFile).toHaveBeenCalledWith(
			'git',
			['checkout', '-b', 'feature'],
			expect.objectContaining({ cwd: '/project' }),
			expect.any(Function)
		);
	});

	it('creates branch from specified base', async () => {
		mockExecSuccess('');
		await gitCheckoutBranch('feature', '/project', 'main');
		expect(mockedExecFile).toHaveBeenCalledWith(
			'git',
			['checkout', '-b', 'feature', 'main'],
			expect.objectContaining({ cwd: '/project' }),
			expect.any(Function)
		);
	});
});

// ── gitBranchExists ─────────────────────────────────────────────────────────

describe('gitBranchExists', () => {
	it('returns true when branch exists', async () => {
		mockExecSuccess('abc123\n');
		const exists = await gitBranchExists('main', '/project');
		expect(exists).toBe(true);
	});

	it('returns false when branch does not exist', async () => {
		mockExecError('fatal: not a valid object name');
		const exists = await gitBranchExists('nonexistent', '/project');
		expect(exists).toBe(false);
	});
});

// ── gitCheckoutExistingBranch ───────────────────────────────────────────────

describe('gitCheckoutExistingBranch', () => {
	it('switches to existing branch', async () => {
		mockExecSuccess('');
		await gitCheckoutExistingBranch('main', '/project');
		expect(mockedExecFile).toHaveBeenCalledWith(
			'git',
			['checkout', 'main'],
			expect.objectContaining({ cwd: '/project' }),
			expect.any(Function)
		);
	});
});

describe('getWorkingTreeLineStats', () => {
	it('parses counts keyed by path and skips binary rows', async () => {
		mockExecSuccess('3\t1\tlib/a.dart\0-\t-\tassets/logo.png\0');
		const stats = await getWorkingTreeLineStats('/project');
		expect(Object.fromEntries(stats)).toEqual({ 'lib/a.dart': { additions: 3, deletions: 1 } });
		expect(mockedExecFile).toHaveBeenCalledWith(
			'git',
			['--no-optional-locks', 'diff', '--numstat', '-z', 'HEAD'],
			expect.anything(),
			expect.any(Function)
		);
	});

	it('registers only the new path of a rename', async () => {
		mockExecSuccess('2\t0\t\0lib/old.dart\0lib/new.dart\0');
		const stats = await getWorkingTreeLineStats('/project');
		expect([...stats.keys()]).toEqual(['lib/new.dart']);
		expect(stats.get('lib/new.dart')).toEqual({ additions: 2, deletions: 0 });
	});

	it('keeps paths that contain tabs', async () => {
		mockExecSuccess('1\t0\tweird\tname.txt\0');
		const stats = await getWorkingTreeLineStats('/project');
		expect([...stats.keys()]).toEqual(['weird\tname.txt']);
	});
});
