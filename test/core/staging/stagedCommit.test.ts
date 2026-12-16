import { describe, expect, it } from 'vitest';
import { parseRawDiff } from '../../../src/core/staging/stagedCommit';

describe('parseRawDiff', () => {
	it('collects added, modified, and deleted entries with their paths', () => {
		const raw = [
			':000000 100644 0000000 0000000 A',
			'added.ts',
			':100644 100644 aaaaaaa bbbbbbb M',
			'modified.ts',
			':100644 000000 1111111 0000000 D',
			'deleted.ts',
			'',
		].join('\0');

		expect(parseRawDiff(raw)).toEqual({
			files: ['added.ts', 'modified.ts', 'deleted.ts'],
			paths: ['added.ts', 'modified.ts', 'deleted.ts'],
			hasConflicts: false,
		});
	});

	it('reports renames and copies with both paths and an arrow label', () => {
		const raw = [
			':100644 100644 aaaaaaa bbbbbbb R100',
			'old/name.ts',
			'new/name.ts',
			':100644 100644 aaaaaaa bbbbbbb C90',
			'source.ts',
			'copy.ts',
			'',
		].join('\0');

		expect(parseRawDiff(raw)).toEqual({
			files: ['old/name.ts -> new/name.ts', 'source.ts -> copy.ts'],
			paths: ['old/name.ts', 'new/name.ts', 'source.ts', 'copy.ts'],
			hasConflicts: false,
		});
	});

	it('flags unmerged entries without treating them as staged files', () => {
		const raw = [
			'::100644 100644 100644 aaaaaaa bbbbbbb ccccccc UU',
			'conflicted.ts',
			':100644 100644 aaaaaaa bbbbbbb M',
			'other.ts',
			'',
		].join('\0');

		expect(parseRawDiff(raw)).toEqual({
			files: ['other.ts'],
			paths: ['other.ts'],
			hasConflicts: true,
		});
	});

	it('preserves special characters and newlines in paths', () => {
		const specialPath = 'dir/a -> [b]\nfile.ts';
		const raw = `:000000 100644 0000000 0000000 A\0${specialPath}\0`;

		expect(parseRawDiff(raw).paths).toEqual([specialPath]);
	});
});
