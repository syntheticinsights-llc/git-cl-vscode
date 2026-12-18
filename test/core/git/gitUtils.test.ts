import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as childProcess from 'child_process';
import {
	getGitRoot,
	getGitStatus,
	getGitStatusSnapshot,
	parseNumstatZ,
	parsePorcelainStatus,
	gitAdd,
	gitReset,
	gitCheckout,
	getHeadFiles,
	gitRemoveFromIndex,
	gitCommit,
	gitDiff,
	getWorkingTreeLineStats,
	getCurrentBranch,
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

function mockExecSequence(...steps: Array<{ stdout?: string; error?: string }>) {
	let call = 0;
	mockedExecFile.mockImplementation((_cmd, _args, _opts, callback) => {
		const step = steps[Math.min(call++, steps.length - 1)];
		if (step.error) {
			(callback as Function)(new Error(step.error), '', step.error);
		} else {
			(callback as Function)(null, step.stdout ?? '', '');
		}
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
			['--literal-pathspecs', 'checkout', 'HEAD', '--', 'a.ts'],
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
			['--no-optional-locks', '--literal-pathspecs', 'ls-tree', '-r', '--name-only', '-z', 'HEAD', '--', 'a.ts', 'dir/b.ts', 'new.ts'],
			expect.objectContaining({ cwd: '/project' }),
			expect.any(Function)
		);
	});

	it('returns empty set when HEAD is unborn', async () => {
		mockExecError('fatal: Not a valid object name HEAD');
		expect(await getHeadFiles(['a.ts'], '/project')).toEqual(new Set());
	});

	it('throws when ls-tree fails after HEAD was confirmed', async () => {
		mockExecSequence({ error: 'fatal: bad tree' }, { stdout: 'abc123\n' });
		await expect(getHeadFiles(['a.ts'], '/project')).rejects.toThrow('git ls-tree failed');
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
			['--literal-pathspecs', 'rm', '--cached', '-f', '--ignore-unmatch', '--', 'new.ts', 'intent.ts'],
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

describe('parseNumstatZ', () => {
	it('keeps tabs inside paths and records renames under their new path', () => {
		const output = [
			'3\t1\tdir/a\tb.txt',
			'0\t0\t',
			'old name.txt',
			'new name.txt',
			'2\t0\t',
			'copied-source.txt',
			'copied-target.txt',
		].join('\0') + '\0';
		const stats = parseNumstatZ(output);
		expect(stats.get('dir/a\tb.txt')).toEqual({ additions: 3, deletions: 1 });
		expect(stats.get('new name.txt')).toEqual({ additions: 0, deletions: 0 });
		expect(stats.has('old name.txt')).toBe(false);
		expect(stats.get('copied-target.txt')).toEqual({ additions: 2, deletions: 0 });
	});

	it('marks binary entries without numeric counts as undefined', () => {
		const stats = parseNumstatZ('-\t-\timage.bin\0-\t-\t\0old.bin\0new.bin\0');
		expect(stats.has('image.bin')).toBe(true);
		expect(stats.get('image.bin')).toBeUndefined();
		expect(stats.has('new.bin')).toBe(true);
		expect(stats.get('new.bin')).toBeUndefined();
	});
});
