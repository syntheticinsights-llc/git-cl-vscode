import { describe, expect, it } from 'vitest';
import type { ChangelistSnapshot } from '../../panel/src/api/client';
import { buildChangelistIndexTree, rowOf } from '../../panel/src/workbench/treeData';

function snapshotWith(
	prefixTree: ChangelistSnapshot['prefixTree'],
	changelistNames: string[],
): ChangelistSnapshot {
	return {
		repo: { root: '/repo', name: 'repo', branch: 'main', head: 'abc', specialState: null },
		changelists: changelistNames.map((name) => ({
			name,
			files: [`${name}.txt`],
			stagedCount: 0,
			unstagedCount: 1,
		})),
		prefixTree,
		unassigned: [],
		fileTreeByGroup: {},
		files: {},
		changes: { staged: [], unstaged: [] },
		stagedSnapshot: { fingerprint: 'x', hasStaged: false, hasConflicts: false, files: [] },
		archives: [],
	};
}

describe('buildChangelistIndexTree', () => {
	it('counts changelist leaves recursively for nested prefix groups', () => {
		const snapshot = snapshotWith(
			[
				{ type: 'item', item: 'solo' },
				{
					type: 'group',
					prefix: 'feat',
					children: [
						{ type: 'item', item: 'feat-a' },
						{
							type: 'group',
							prefix: 'feat-ui',
							children: [
								{ type: 'item', item: 'feat-ui-a' },
								{ type: 'item', item: 'feat-ui-b' },
							],
						},
					],
				},
			],
			['solo', 'feat-a', 'feat-ui-a', 'feat-ui-b'],
		);

		const nodes = buildChangelistIndexTree(snapshot);
		const solo = rowOf(nodes[0]!);
		expect(solo.kind).toBe('changelist');

		const group = rowOf(nodes[1]!);
		expect(group).toMatchObject({ kind: 'prefix', label: 'feat', changelistCount: 3 });

		const nestedGroup = rowOf(nodes[1]!.children![1]!);
		expect(nestedGroup).toMatchObject({ kind: 'prefix', label: 'ui', changelistCount: 2 });
	});
});
