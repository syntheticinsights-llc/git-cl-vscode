import { describe, expect, it } from 'vitest';
import {
	classifyStagingState,
	summarizeStaging,
} from '../../../src/core/git/stagingState';

function statusMap(entries: Record<string, string>): Map<string, string> {
	return new Map(Object.entries(entries));
}

describe('classifyStagingState', () => {
	it('classifies every combination of staged and unstaged changes', () => {
		const status = statusMap({
			'none.ts': '  ',
			'unstaged.ts': ' M',
			'staged.ts': 'M ',
			'partial.ts': 'MM',
			'untracked.ts': '??',
			'deleted-staged.ts': 'D ',
			'deleted-unstaged.ts': ' D',
		});

		expect(classifyStagingState(['none.ts'], status)).toBe('none');
		expect(classifyStagingState(['unstaged.ts'], status)).toBe('unstaged');
		expect(classifyStagingState(['staged.ts'], status)).toBe('staged');
		expect(classifyStagingState(['partial.ts'], status)).toBe('partial');
		expect(classifyStagingState(['untracked.ts'], status)).toBe('unstaged');
		expect(classifyStagingState(['deleted-staged.ts'], status)).toBe('staged');
		expect(classifyStagingState(['deleted-unstaged.ts'], status)).toBe('unstaged');
	});

	it('returns conflict for any unmerged status on any path', () => {
		for (const code of ['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU']) {
			expect(classifyStagingState(['file.ts'], statusMap({ 'file.ts': code }))).toBe('conflict');
		}
	});

	it('treats both sides of a merged rename as one row', () => {
		expect(classifyStagingState(['new.ts', 'old.ts'], statusMap({
			'new.ts': ' A',
			'old.ts': ' D',
		}))).toBe('unstaged');
		expect(classifyStagingState(['new.ts', 'old.ts'], statusMap({
			'new.ts': 'A ',
			'old.ts': 'D ',
		}))).toBe('staged');
		expect(classifyStagingState(['new.ts', 'old.ts'], statusMap({
			'new.ts': 'AM',
			'old.ts': 'D ',
		}))).toBe('partial');
	});

	it('classifies a missing status as none', () => {
		expect(classifyStagingState(['missing.ts'], new Map())).toBe('none');
	});
});

describe('summarizeStaging', () => {
	it('counts fully staged, partial, unstaged, and conflicted rows separately', () => {
		const status = statusMap({
			'staged.ts': 'M ',
			'partial.ts': 'MM',
			'unstaged.ts': ' M',
			'untracked.ts': '??',
			'conflict.ts': 'UU',
			'renamed-new.ts': 'AM',
			'renamed-old.ts': 'D ',
			'clean.ts': '  ',
		});
		const renames = new Map([['renamed-new.ts', 'renamed-old.ts']]);

		expect(summarizeStaging(
			['staged.ts', 'partial.ts', 'unstaged.ts', 'untracked.ts', 'conflict.ts', 'renamed-new.ts', 'clean.ts'],
			renames,
			status
		)).toEqual({
			total: 7,
			staged: 1,
			partial: 2,
			unstaged: 2,
			conflicts: 1,
		});
	});

	it('reports an empty summary for no visible files', () => {
		expect(summarizeStaging([], new Map(), new Map())).toEqual({
			total: 0,
			staged: 0,
			partial: 0,
			unstaged: 0,
			conflicts: 0,
		});
	});
});
