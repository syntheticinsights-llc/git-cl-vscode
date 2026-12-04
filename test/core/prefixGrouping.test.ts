import { describe, expect, it } from 'vitest';
import { groupBySharedPrefix } from '../../src/core/prefixGrouping';
import { prefixGroupChildLabel } from '../../src/views/treeNodes';

const group = (names: readonly string[]) => groupBySharedPrefix(names, name => name);

describe('groupBySharedPrefix', () => {
	it('folds the numbered steps of one task under their shared prefix', () => {
		const names = ['filter-title-flight-1-label-api', 'filter-title-flight-2-hero'];

		expect(group(names)).toEqual([
			{ type: 'group', prefix: 'filter-title-flight', items: names },
		]);
	});

	it('folds a handoff changelist with the task steps it documents', () => {
		const names = ['main-navigation-refactor-handoff', 'main-navigation-2-editor-split'];

		expect(group(names)).toEqual([
			{ type: 'group', prefix: 'main-navigation', items: names },
		]);
	});

	it('leaves changelists alone when they share only one segment', () => {
		const names = ['editor-source-styling-1-font', 'editor-desktop-rail'];

		expect(group(names)).toEqual([
			{ type: 'item', item: names[0] },
			{ type: 'item', item: names[1] },
		]);
	});

	it('keeps unrelated changelists at their original positions', () => {
		const names = ['a-b-1', 'l10n-shared', 'a-b-2', 'solo'];

		expect(group(names)).toEqual([
			{ type: 'group', prefix: 'a-b', items: ['a-b-1', 'a-b-2'] },
			{ type: 'item', item: 'l10n-shared' },
			{ type: 'item', item: 'solo' },
		]);
	});

	it('leaves a lone member of a candidate prefix flat', () => {
		const names = ['x-y-1', 'x-y-1-z', 'x-y-2'];

		expect(group(names)).toEqual([
			{ type: 'group', prefix: 'x-y-1', items: ['x-y-1', 'x-y-1-z'] },
			{ type: 'item', item: 'x-y-2' },
		]);
	});

	it('keeps every member when a prefix is also a whole changelist name', () => {
		const names = ['foo-bar', 'foo-bar-baz'];

		expect(group(names)).toEqual([
			{ type: 'group', prefix: 'foo-bar', items: names },
		]);
	});

	it('returns a single changelist unchanged', () => {
		expect(group(['only-one'])).toEqual([{ type: 'item', item: 'only-one' }]);
	});
});

describe('prefixGroupChildLabel', () => {
	it('drops the shared prefix from a grouped row', () => {
		expect(prefixGroupChildLabel('filter-title-flight', 'filter-title-flight-2-hero')).toBe('2-hero');
	});

	it('keeps the full name when the prefix leaves nothing behind', () => {
		expect(prefixGroupChildLabel('foo-bar', 'foo-bar')).toBe('foo-bar');
	});

	it('keeps names that only share a textual prefix', () => {
		expect(prefixGroupChildLabel('foo', 'foobar-baz')).toBe('foobar-baz');
	});
});
