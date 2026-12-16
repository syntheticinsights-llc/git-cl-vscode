import { describe, expect, it } from 'vitest';
import { groupBySharedPrefix } from '../../../src/core/changelists/prefixGrouping';
import { prefixGroupChildLabel } from '../../../src/extension/tree/treeNodes';

const group = (names: readonly string[]) => groupBySharedPrefix(names, name => name);

const item = (name: string) => ({ type: 'item', item: name });

describe('groupBySharedPrefix', () => {
	it('folds the numbered steps of one task under their shared prefix', () => {
		const names = ['filter-title-flight-1-label-api', 'filter-title-flight-2-hero'];

		expect(group(names)).toEqual([
			{ type: 'group', prefix: 'filter-title-flight', children: names.map(item) },
		]);
	});

	it('folds a handoff changelist with the task steps it documents', () => {
		const names = ['main-navigation-refactor-handoff', 'main-navigation-2-editor-split'];

		expect(group(names)).toEqual([
			{ type: 'group', prefix: 'main-navigation', children: names.map(item) },
		]);
	});

	it('leaves changelists alone when they share only one segment', () => {
		const names = ['editor-source-styling-1-font', 'editor-desktop-rail'];

		expect(group(names)).toEqual(names.map(item));
	});

	it('keeps unrelated changelists at their original positions', () => {
		const names = ['a-b-1', 'l10n-shared', 'a-b-2', 'solo'];

		expect(group(names)).toEqual([
			{ type: 'group', prefix: 'a-b', children: [item('a-b-1'), item('a-b-2')] },
			item('l10n-shared'),
			item('solo'),
		]);
	});

	it('nests a second header where a grouped prefix branches again', () => {
		const names = ['task-history-1-timeline', 'task-history-1-status', 'task-history-2-x'];

		expect(group(names)).toEqual([
			{
				type: 'group',
				prefix: 'task-history',
				children: [
					{
						type: 'group',
						prefix: 'task-history-1',
						children: [item('task-history-1-timeline'), item('task-history-1-status')],
					},
					item('task-history-2-x'),
				],
			},
		]);
	});

	it('merges a single chain of shared segments into one header', () => {
		const names = ['alpha-beta-gamma-1', 'alpha-beta-delta-2'];

		expect(group(names)).toEqual([
			{
				type: 'group',
				prefix: 'alpha-beta',
				children: [item('alpha-beta-gamma-1'), item('alpha-beta-delta-2')],
			},
		]);
	});

	it('flattens rows that would need a third header', () => {
		const names = ['a-b-c-1-x-p', 'a-b-c-1-x-q', 'a-b-c-1-y-r', 'a-b-c-2-z'];

		expect(group(names)).toEqual([
			{
				type: 'group',
				prefix: 'a-b-c',
				children: [
					{
						type: 'group',
						prefix: 'a-b-c-1',
						children: [
							item('a-b-c-1-x-p'),
							item('a-b-c-1-x-q'),
							item('a-b-c-1-y-r'),
						],
					},
					item('a-b-c-2-z'),
				],
			},
		]);
	});

	it('nests a prefix group that is also a whole changelist name', () => {
		const names = ['x-y-1', 'x-y-1-z', 'x-y-2'];

		expect(group(names)).toEqual([
			{
				type: 'group',
				prefix: 'x-y',
				children: [
					{
						type: 'group',
						prefix: 'x-y-1',
						children: [item('x-y-1'), item('x-y-1-z')],
					},
					item('x-y-2'),
				],
			},
		]);
	});

	it('keeps every member when a prefix is also a whole changelist name', () => {
		const names = ['foo-bar', 'foo-bar-baz'];

		expect(group(names)).toEqual([
			{ type: 'group', prefix: 'foo-bar', children: names.map(item) },
		]);
	});

	it('returns a single changelist unchanged', () => {
		expect(group(['only-one'])).toEqual([item('only-one')]);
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
