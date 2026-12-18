import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChangelistStore } from '../../../src/core/changelists/changelistStore';
import { statusCommand } from '../../../src/cli/commands/statusCommand';
import { commitAll, createArchiveCommit, createTestRepo, TestRepo } from '../../helpers/gitRepo';

const captured = vi.hoisted(() => ({ lines: [] as string[] }));

vi.mock('../../../src/cli/command', async importOriginal => {
	const actual = await importOriginal<typeof import('../../../src/cli/command')>();
	return {
		...actual,
		print: (text = '') => captured.lines.push(text),
		printError: (text: string) => captured.lines.push(text),
	};
});

const temps: TestRepo[] = [];

afterEach(() => {
	while (temps.length > 0) {
		temps.pop()?.cleanup();
	}
	captured.lines.length = 0;
});

describe('git-cl status', () => {
	it('shows active changelists and Archived Changelists from git-cl/* branches', async () => {
		const repo = createTestRepo('git-cl-status-');
		temps.push(repo);
		repo.write('a.txt', 'base\n');
		const head = commitAll(repo, 'initial');
		repo.write('a.txt', 'changed\n');
		const store = new ChangelistStore(repo.root, path.join(repo.root, '.git'));
		store.load();
		store.addFiles('active', ['a.txt']);
		store.save();
		createArchiveCommit(repo, 'archived-work', head, { 'arch.txt': { content: 'archived\n' } }, 'main');

		const realRoot = fs.realpathSync(repo.root);
		const code = await statusCommand.run({ gitRoot: realRoot, gitCommonDir: path.join(realRoot, '.git') }, {}, []);

		expect(code).toBe(0);
		const output = captured.lines.join('\n');
		expect(output).toContain('active:');
		expect(output).toContain('Archived Changelists:');
		expect(output).toContain('archived-work (local, 1 file,');
	});

	it('skips archive queries entirely when active changelist names are selected', async () => {
		const repo = createTestRepo('git-cl-status-filter-');
		temps.push(repo);
		repo.write('a.txt', 'base\n');
		const head = commitAll(repo, 'initial');
		repo.write('a.txt', 'changed\n');
		const store = new ChangelistStore(repo.root, path.join(repo.root, '.git'));
		store.load();
		store.addFiles('active', ['a.txt']);
		store.save();
		const broken = execFileSync('git', ['hash-object', '-t', 'commit', '-w', '--stdin'], {
			cwd: repo.root,
			input: `tree ${'1'.repeat(40)}\nparent ${head}\nauthor T <t@e> 1700000000 +0000\ncommitter T <t@e> 1700000000 +0000\n\ngit-cl archive: broken\n`,
			encoding: 'utf8',
		}).trim();
		repo.git('update-ref', 'refs/heads/git-cl/broken', broken);

		const realRoot = fs.realpathSync(repo.root);
		const code = await statusCommand.run({ gitRoot: realRoot, gitCommonDir: path.join(realRoot, '.git') }, {}, ['active']);

		expect(code).toBe(0);
		const output = captured.lines.join('\n');
		expect(output).toContain('active:');
		expect(output).not.toContain('Archived Changelists:');
		expect(output).not.toContain('Skipping archive');
	});
});
