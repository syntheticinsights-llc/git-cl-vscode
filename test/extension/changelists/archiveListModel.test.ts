import { describe, expect, it } from 'vitest';
import type { ArchiveEntry } from '../../../src/core/changelists/archiveStore';
import { buildChangelistGroupNodes, formatArchiveTooltip, reconcileGroupNodes } from '../../../src/extension/changelists/changelistListModel';
import {
	formatArchiveFileDescription,
	listNodeKey,
	parseGroupRef,
	serializeGroupRef,
} from '../../../src/extension/tree/treeNodes';

function entry(name: string, syncState: ArchiveEntry['syncState'] = 'local'): ArchiveEntry {
	return {
		name,
		syncState,
		commitSha: `sha-${name}`,
		timestamp: '2026-12-18T10:00:00+08:00',
		sourceBranch: 'main',
		files: [{ path: 'src/a.ts', status: 'M', lineStats: { additions: 2, deletions: 1 } }],
	};
}

describe('Archived section list model', () => {
	it('places Unassigned and Archived after active changelists in display order', () => {
		const nodes = buildChangelistGroupNodes({
			repoRoot: '/repo',
			changelistNames: ['feature'],
			archives: [entry('old-work', 'remote')],
			hasUnassigned: true,
			groupByPrefix: false,
		});
		expect(nodes.map(node => node.type)).toEqual([
			'changelist',
			'unassignedSection',
			'archivedSection',
		]);
		const section = nodes[2];
		expect(section.type).toBe('archivedSection');
		expect(listNodeKey(section)).toBe('/repo::archived');
		if (section.type === 'archivedSection') {
			expect(section.archives.map(row => row.name)).toEqual(['old-work']);
			expect(section.archives[0].entry.syncState).toBe('remote');
		}
	});

	it('omits the Archived section when there are no archives', () => {
		const nodes = buildChangelistGroupNodes({
			repoRoot: '/repo',
			changelistNames: [],
			archives: [],
			hasUnassigned: false,
			groupByPrefix: true,
		});
		expect(nodes).toEqual([]);
	});

	it('reconciles archive rows in place and refreshes their entry snapshot', () => {
		const first = buildChangelistGroupNodes({
			repoRoot: '/repo',
			changelistNames: [],
			archives: [entry('old-work', 'local')],
			hasUnassigned: false,
			groupByPrefix: false,
		});
		const section = first[0];
		expect(section.type).toBe('archivedSection');
		if (section.type !== 'archivedSection') {
			return;
		}
		const oldRow = section.archives[0];
		const oldSection = section;
		const next = reconcileGroupNodes(first, buildChangelistGroupNodes({
			repoRoot: '/repo',
			changelistNames: [],
			archives: [entry('old-work', 'synced')],
			hasUnassigned: false,
			groupByPrefix: false,
		}));
		expect(next[0]).toBe(oldSection);
		if (next[0].type === 'archivedSection') {
			expect(next[0].archives[0]).toBe(oldRow);
			expect(next[0].archives[0].entry.syncState).toBe('synced');
		}
	});
});

describe('archive node helpers', () => {
	it('round-trips an archive GroupRef through workspace state', () => {
		const ref = { repoRoot: '/repo', type: 'archive' as const, name: 'old-work' };
		expect(parseGroupRef('/repo', serializeGroupRef(ref))).toEqual(ref);
		expect(serializeGroupRef(ref)).toBe('archive:old-work');
	});

	it('shows only the refs that exist in the archive tooltip', () => {
		const remoteOnly = { ...entry('cloud', 'remote'), remote: 'origin', remoteSha: 'r1' };
		const remoteTip = formatArchiveTooltip(remoteOnly);
		expect(remoteTip).toContain('Remote: origin (refs/remotes/origin/git-cl/cloud)');
		expect(remoteTip).not.toContain('refs/heads/git-cl/cloud');

		const synced = { ...entry('cloud', 'synced'), remote: 'origin', localSha: 'r1', remoteSha: 'r1' };
		const syncedTip = formatArchiveTooltip(synced);
		expect(syncedTip).toContain('Branch: refs/heads/git-cl/cloud');
		expect(syncedTip).toContain('Remote: origin (refs/remotes/origin/git-cl/cloud)');

		const localOnly = { ...entry('solo', 'local'), localSha: 'l1' };
		const localTip = formatArchiveTooltip(localOnly);
		expect(localTip).toContain('Branch: refs/heads/git-cl/solo');
		expect(localTip).not.toContain('Remote:');
	});

	it('formats archive file rows with status, rename and line stats', () => {
		expect(formatArchiveFileDescription('src/new.ts', 'R', { additions: 3, deletions: 1 }, 'src/old.ts', 'src'))
			.toBe('src · R · ← old.ts · +3 -1');
		expect(formatArchiveFileDescription('src/a.ts', 'A', undefined)).toBe('A');
	});

});
