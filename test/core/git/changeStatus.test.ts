import { describe, expect, it } from 'vitest';
import { parsePorcelainChanges } from '../../../src/core/git/changeStatus';

function z(...entries: string[]): string {
	return entries.map(entry => `${entry}\0`).join('');
}

describe('parsePorcelainChanges', () => {
	it('splits a partially staged file into staged and unstaged entries', () => {
		const changes = parsePorcelainChanges(z('MM src/a.ts'));

		expect(changes.staged).toEqual([
			{ path: 'src/a.ts', kind: 'modified', status: 'M' },
		]);
		expect(changes.unstaged).toEqual([
			{ path: 'src/a.ts', kind: 'modified', status: 'M' },
		]);
	});

	it('reports untracked files only as unstaged additions', () => {
		const changes = parsePorcelainChanges(z('?? notes/new file.txt'));

		expect(changes.staged).toEqual([]);
		expect(changes.unstaged).toEqual([
			{ path: 'notes/new file.txt', kind: 'untracked', status: '?' },
		]);
	});

	it('maps every unmerged status to a single conflict entry on the unstaged side', () => {
		for (const code of ['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU']) {
			const changes = parsePorcelainChanges(z(`${code} conflict.txt`));

			expect(changes.staged).toEqual([]);
			expect(changes.unstaged).toEqual([
				{ path: 'conflict.txt', kind: 'conflicted', status: 'U' },
			]);
		}
	});

	it('keeps rename origin on the side git reported it', () => {
		const stagedRename = parsePorcelainChanges(z('R  new/dir.ts', 'old/dir.ts'));
		expect(stagedRename.staged).toEqual([
			{ path: 'new/dir.ts', origPath: 'old/dir.ts', kind: 'renamed', status: 'R' },
		]);
		expect(stagedRename.unstaged).toEqual([]);

		const unstagedRename = parsePorcelainChanges(z(' R new/dir.ts', 'old/dir.ts'));
		expect(unstagedRename.staged).toEqual([]);
		expect(unstagedRename.unstaged).toEqual([
			{ path: 'new/dir.ts', origPath: 'old/dir.ts', kind: 'renamed', status: 'R' },
		]);
	});

	it('treats copied entries as additions carrying an origin path', () => {
		const changes = parsePorcelainChanges(z('C  copy.ts', 'source.ts'));

		expect(changes.staged).toEqual([
			{ path: 'copy.ts', origPath: 'source.ts', kind: 'copied', status: 'C' },
		]);
	});

	it('ignores clean entries and keeps both sides of an intent-to-add file', () => {
		const changes = parsePorcelainChanges(z('  clean.ts', ' A intent.ts'));

		expect(changes.staged).toEqual([]);
		expect(changes.unstaged).toEqual([
			{ path: 'intent.ts', kind: 'added', status: 'A' },
		]);
	});
});
