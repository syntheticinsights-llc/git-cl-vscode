import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { getGitStatusSnapshot } from '../../../src/core/git/gitUtils';
import {
	assignRenamePairs,
	detectRenamePairs,
	planRenamePairCandidates,
	similarityFromLineCounts,
} from '../../../src/core/git/renamePairing';

describe('similarityFromLineCounts', () => {
	it('scores an unchanged file as a full match', () => {
		expect(similarityFromLineCounts(100, 100, 100)).toBe(1);
	});

	it('scores surviving lines over the larger side', () => {
		expect(similarityFromLineCounts(100, 60, 60)).toBe(0.6);
		expect(similarityFromLineCounts(10, 20, 5)).toBe(0.25);
	});

	it("keeps git's 50% default as the boundary", () => {
		expect(similarityFromLineCounts(10, 10, 5)).toBe(0.5);
		expect(similarityFromLineCounts(10, 10, 4)).toBe(0.4);
	});

	it('scores an empty origin as no match', () => {
		expect(similarityFromLineCounts(0, 5, 0)).toBe(0);
	});
});

describe('assignRenamePairs', () => {
	const candidate = (originPath: string, newPath: string, similarity: number) => ({
		originPath,
		newPath,
		similarity,
		lineStats: { additions: 1, deletions: 2 },
	});

	it('pairs the best match first when one new path could take several origins', () => {
		const picked = assignRenamePairs([
			candidate('a.dart', 'move/a.dart', 0.6),
			candidate('b.dart', 'move/a.dart', 0.9),
		]);
		expect(picked).toEqual([candidate('b.dart', 'move/a.dart', 0.9)]);
	});

	it('never reuses a path on either side', () => {
		const picked = assignRenamePairs([
			candidate('a.dart', 'one.dart', 0.9),
			candidate('a.dart', 'two.dart', 0.8),
			candidate('b.dart', 'two.dart', 0.7),
		]);
		expect(picked).toEqual([
			candidate('a.dart', 'one.dart', 0.9),
			candidate('b.dart', 'two.dart', 0.7),
		]);
	});

	it('drops candidates below the similarity threshold', () => {
		expect(assignRenamePairs([candidate('a.dart', 'b.dart', 0.49)])).toEqual([]);
		expect(assignRenamePairs([candidate('a.dart', 'b.dart', 0.5)])).toHaveLength(1);
	});
});

describe('planRenamePairCandidates', () => {
	it('compares every pair while the matrix is small', () => {
		expect(planRenamePairCandidates(['a/one.dart'], ['x/one.dart', 'y/two.dart'])).toEqual([
			{ originPath: 'a/one.dart', news: ['x/one.dart', 'y/two.dart'] },
		]);
	});

	it('falls back to same-basename pairs when the matrix is large', () => {
		const origins = Array.from({ length: 201 }, (_, i) => `old/${i}.txt`);
		origins.push('old/moved.dart');
		const plan = planRenamePairCandidates(origins, ['new/moved.dart', 'new/other.txt']);
		expect(plan).toEqual([{ originPath: 'old/moved.dart', news: ['new/moved.dart'] }]);
	});

	it('drops origins with no candidate at all', () => {
		const origins = Array.from({ length: 201 }, (_, i) => `old/${i}.txt`);
		expect(planRenamePairCandidates(origins, ['new/unrelated.dart'])).toEqual([]);
	});
});

describe('detectRenamePairs candidate filtering and cancellation', () => {
	it('reads no HEAD or disk when capped candidates share no basename', async () => {
		const status = new Map<string, string>();
		for (let i = 0; i < 201; i++) {
			status.set(`old/${i}.txt`, ' D');
		}
		status.set('new/unrelated.dart', '??');
		const originReads: string[] = [];
		const newReads: string[] = [];

		const pairing = await detectRenamePairs(status, new Map(), '/unused', {
			readOrigin: async filePath => {
				originReads.push(filePath);
				return undefined;
			},
			readNew: async filePath => {
				newReads.push(filePath);
				return undefined;
			},
		});

		expect(originReads).toEqual([]);
		expect(newReads).toEqual([]);
		expect(pairing.renames.size).toBe(0);
	});

	it('reads HEAD only for origins that have a same-basename candidate', async () => {
		const status = new Map<string, string>();
		for (let i = 0; i < 201; i++) {
			status.set(`old/${i}.txt`, ' D');
		}
		status.set('old/target.dart', ' D');
		status.set('new/target.dart', '??');
		const content = Buffer.from('line one\nline two\n');
		const originReads: string[] = [];
		const newReads: string[] = [];

		const pairing = await detectRenamePairs(status, new Map(), '/unused', {
			readOrigin: async filePath => {
				originReads.push(filePath);
				return content;
			},
			readNew: async filePath => {
				newReads.push(filePath);
				return content;
			},
		});

		expect(originReads).toEqual(['old/target.dart']);
		expect(newReads).toEqual(['new/target.dart']);
		expect(pairing.renames.get('new/target.dart')).toBe('old/target.dart');
	});

	it('stops probing after a cancelled origin read and returns no pairs', async () => {
		const status = new Map<string, string>([
			['old/a.dart', ' D'],
			['old/b.dart', ' D'],
			['new/a.dart', '??'],
			['new/b.dart', '??'],
		]);
		let cancelled = false;
		const originReads: string[] = [];
		const newReads: string[] = [];

		const pairing = await detectRenamePairs(status, new Map(), '/unused', {
			isCancelled: () => cancelled,
			readOrigin: async filePath => {
				originReads.push(filePath);
				cancelled = true;
				return Buffer.from('shared\n');
			},
			readNew: async filePath => {
				newReads.push(filePath);
				return Buffer.from('shared\n');
			},
		});

		expect(originReads).toEqual(['old/a.dart']);
		expect(newReads).toEqual([]);
		expect(pairing.renames.size).toBe(0);
	});

	it('stops probing midway through a cancelled origin batch', async () => {
		const status = new Map<string, string>([
			['old/a.dart', ' D'],
			['new/one.dart', '??'],
			['new/two.dart', '??'],
		]);
		let cancelled = false;
		const newReads: string[] = [];

		const pairing = await detectRenamePairs(status, new Map(), '/unused', {
			isCancelled: () => cancelled,
			readOrigin: async () => Buffer.from('shared\n'),
			readNew: async filePath => {
				newReads.push(filePath);
				cancelled = true;
				return Buffer.from('shared\n');
			},
		});

		expect(newReads).toEqual(['new/one.dart']);
		expect(pairing.renames.size).toBe(0);
	});
});

describe('detectRenamePairs against git', () => {
	let repo: string;

	const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf-8' });
	const write = (file: string, content: string) => {
		fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
		fs.writeFileSync(path.join(repo, file), content);
	};
	const committed = (file: string, content: string) => {
		write(file, content);
		git('add', '-A');
		git('commit', '-qm', file);
	};

	const detect = async () => {
		const { status, renames } = await getGitStatusSnapshot(repo);
		return detectRenamePairs(status, renames, repo);
	};

	const setup = () => {
		repo = fs.mkdtempSync(path.join(os.tmpdir(), 'git-cl-rename-pair-'));
		git('init', '-q', '.');
		git('config', 'user.email', 'test@example.com');
		git('config', 'user.name', 'test');
		committed('lib/old.dart', Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\n') + '\n');
	};

	it('pairs an exact move made without git and reports no line change', async () => {
		setup();
		const content = fs.readFileSync(path.join(repo, 'lib/old.dart'), 'utf-8');
		fs.mkdirSync(path.join(repo, 'windows'));
		fs.renameSync(path.join(repo, 'lib/old.dart'), path.join(repo, 'windows/new.dart'));

		const pairing = await detect();

		expect(pairing.renames.get('windows/new.dart')).toBe('lib/old.dart');
		expect(pairing.lineStats.get('windows/new.dart')).toEqual({ additions: 0, deletions: 0 });
	});

	it('pairs a move with edits and counts the old-to-new delta', async () => {
		setup();
		const lines = Array.from({ length: 40 }, (_, i) => `line ${i}`);
		lines[0] = 'line 0 edited';
		lines.push('appended tail');
		fs.mkdirSync(path.join(repo, 'windows'));
		fs.rmSync(path.join(repo, 'lib/old.dart'));
		fs.writeFileSync(path.join(repo, 'windows/new.dart'), lines.join('\n') + '\n');

		const pairing = await detect();

		expect(pairing.renames.get('windows/new.dart')).toBe('lib/old.dart');
		expect(pairing.lineStats.get('windows/new.dart')).toEqual({ additions: 2, deletions: 1 });
	});

	it('leaves unrelated delete and addition unpaired', async () => {
		setup();
		fs.rmSync(path.join(repo, 'lib/old.dart'));
		write('other/brand-new.dart', 'totally different content\n');

		const pairing = await detect();

		expect(pairing.renames.size).toBe(0);
		expect(pairing.lineStats.size).toBe(0);
	});
});
