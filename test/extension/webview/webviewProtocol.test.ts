import { describe, expect, it, vi } from 'vitest';
import type { ChangeEntry } from '../../../src/core/git/changeStatus';
import {
	handleHostAction,
	type WebviewHostActions,
} from '../../../src/extension/webview/webviewProtocol';

function createDeps(overrides: Partial<WebviewHostActions> = {}): {
	deps: WebviewHostActions;
	selectRepository: ReturnType<typeof vi.fn>;
	resolveRepo: ReturnType<typeof vi.fn>;
	openWorkingDiff: ReturnType<typeof vi.fn>;
	openChangeDiff: ReturnType<typeof vi.fn>;
	openArchiveDiff: ReturnType<typeof vi.fn>;
	openSourceFile: ReturnType<typeof vi.fn>;
	copyText: ReturnType<typeof vi.fn>;
	reportError: ReturnType<typeof vi.fn>;
} {
	const selectRepository = vi.fn();
	const resolveRepo = vi.fn(async (input: string) => input);
	const openWorkingDiff = vi.fn(async () => undefined);
	const openChangeDiff = vi.fn(async () => undefined);
	const openArchiveDiff = vi.fn(async () => undefined);
	const openSourceFile = vi.fn(async () => undefined);
	const copyText = vi.fn(async () => undefined);
	const reportError = vi.fn();
	const deps: WebviewHostActions = {
		selectRepository,
		resolveRepo,
		openWorkingDiff,
		openChangeDiff,
		openArchiveDiff,
		openSourceFile,
		copyText,
		reportError,
		...overrides,
	};
	return {
		deps,
		selectRepository: deps.selectRepository as ReturnType<typeof vi.fn>,
		resolveRepo: deps.resolveRepo as ReturnType<typeof vi.fn>,
		openWorkingDiff: deps.openWorkingDiff as ReturnType<typeof vi.fn>,
		openChangeDiff: deps.openChangeDiff as ReturnType<typeof vi.fn>,
		openArchiveDiff: deps.openArchiveDiff as ReturnType<typeof vi.fn>,
		openSourceFile: deps.openSourceFile as ReturnType<typeof vi.fn>,
		copyText: deps.copyText as ReturnType<typeof vi.fn>,
		reportError: deps.reportError as ReturnType<typeof vi.fn>,
	};
}

const entry: ChangeEntry = { path: 'src/a.ts', kind: 'modified', status: 'M' };

describe('handleHostAction custom message routing', () => {
	it('selects the repository reported by the panel', async () => {
		const { deps, selectRepository } = createDeps();
		await handleHostAction('select-repo', { repo: '/repo/b' }, deps);
		expect(selectRepository).toHaveBeenCalledWith('/repo/b');
	});

	it('routes working tree diff clicks to the host diff opener', async () => {
		const { deps, openWorkingDiff, resolveRepo } = createDeps({
			resolveRepo: vi.fn(async () => '/canonical/repo'),
		});
		await handleHostAction(
			'open-working-diff',
			{ repo: '/repo', path: 'src/a.ts', renameFrom: 'src/old.ts' },
			deps
		);
		expect(resolveRepo).toHaveBeenCalledWith('/repo');
		expect(openWorkingDiff).toHaveBeenCalledWith('/canonical/repo', 'src/a.ts', 'src/old.ts');
	});

	it('routes staged and unstaged change diffs with the validated entry', async () => {
		const { deps, openChangeDiff } = createDeps();
		await handleHostAction(
			'open-change-diff',
			{ repo: '/repo', entry, section: 'staged' },
			deps
		);
		expect(openChangeDiff).toHaveBeenCalledWith('/repo', entry, 'staged');
		await handleHostAction(
			'open-change-diff',
			{ repo: '/repo', entry: { ...entry, kind: 'bogus' }, section: 'staged' },
			deps
		);
		expect(openChangeDiff).toHaveBeenCalledTimes(1);
	});

	it('routes archive diffs with the archive name and file path', async () => {
		const { deps, openArchiveDiff } = createDeps();
		await handleHostAction(
			'open-archive-diff',
			{ repo: '/repo', archive: 'task-old', path: 'src/a.ts' },
			deps
		);
		expect(openArchiveDiff).toHaveBeenCalledWith('/repo', 'task-old', 'src/a.ts');
	});

	it('opens source files with a defaulted or explicit line', async () => {
		const { deps, openSourceFile } = createDeps();
		await handleHostAction('open-source-file', { repo: '/repo', path: 'src/a.ts' }, deps);
		await handleHostAction('open-source-file', { repo: '/repo', path: 'src/a.ts', line: 12 }, deps);
		await handleHostAction('open-source-file', { repo: '/repo', path: 'src/a.ts', line: 0 }, deps);
		expect(openSourceFile).toHaveBeenNthCalledWith(1, '/repo', 'src/a.ts', 1);
		expect(openSourceFile).toHaveBeenNthCalledWith(2, '/repo', 'src/a.ts', 12);
		expect(openSourceFile).toHaveBeenCalledTimes(2);
	});

	it('forwards non-empty copy-text actions to the host clipboard', async () => {
		const { deps, copyText } = createDeps();
		await handleHostAction('copy-text', { text: 'my-changelist' }, deps);
		await handleHostAction('copy-text', { text: '' }, deps);
		await handleHostAction('copy-text', { text: 123 }, deps);
		expect(copyText).toHaveBeenCalledTimes(1);
		expect(copyText).toHaveBeenCalledWith('my-changelist');
	});

	it('reports resolution failures instead of throwing', async () => {
		const { deps, reportError, openWorkingDiff } = createDeps({
			resolveRepo: vi.fn(async () => {
				throw new Error('Repository is not a workspace repository');
			}),
		});
		await expect(
			handleHostAction('open-working-diff', { repo: '/unknown', path: 'a.ts' }, deps)
		).resolves.toBeUndefined();
		expect(openWorkingDiff).not.toHaveBeenCalled();
		expect(reportError).toHaveBeenCalledWith(
			expect.stringContaining('Repository is not a workspace repository')
		);
	});

	it('ignores malformed and unknown messages', async () => {
		const { deps, selectRepository, openWorkingDiff } = createDeps();
		for (const [name, payload] of [
			['unknown', {}],
			['select-repo', null],
			['select-repo', { repo: '' }],
			['open-working-diff', { repo: '/repo' }],
		] as const) {
			await handleHostAction(name, payload, deps);
		}
		expect(selectRepository).not.toHaveBeenCalled();
		expect(openWorkingDiff).not.toHaveBeenCalled();
	});
});
