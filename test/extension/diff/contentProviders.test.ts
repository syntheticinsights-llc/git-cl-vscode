import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { commitAll, createTestRepo, TestRepo } from '../../helpers/gitRepo';

const vscodeMock = vi.hoisted(() => {
	class EventEmitter<T> {
		private readonly listeners: Array<(value: T) => void> = [];
		readonly event = (listener: (value: T) => void) => {
			this.listeners.push(listener);
			return { dispose: () => undefined };
		};
		fire(value: T): void {
			for (const listener of this.listeners) {
				listener(value);
			}
		}
		dispose(): void {
			this.listeners.length = 0;
		}
	}
	class CancellationError extends Error {}
	return {
		textDocuments: [] as Array<{ uri: unknown }>,
		EventEmitter,
		CancellationError,
	};
});

vi.mock('vscode', () => ({
	EventEmitter: vscodeMock.EventEmitter,
	CancellationError: vscodeMock.CancellationError,
	workspace: { textDocuments: vscodeMock.textDocuments },
}));

import { HeadContentProvider, HEAD_SCHEME } from '../../../src/extension/diff/headContentProvider';
import { IndexContentProvider, INDEX_SCHEME } from '../../../src/extension/diff/indexContentProvider';

const temps: TestRepo[] = [];

function tempRepo(): TestRepo {
	const repo = createTestRepo('git-cl-content-provider-');
	temps.push(repo);
	return repo;
}

beforeEach(() => {
	vscodeMock.textDocuments.length = 0;
});

afterEach(() => {
	vscodeMock.textDocuments.length = 0;
	while (temps.length > 0) {
		temps.pop()?.cleanup();
	}
});

function contentUri(scheme: string, root: string, filePath: string): { scheme: string; path: string; query: string; fragment: string } {
	return {
		scheme,
		path: `/${filePath}`,
		query: encodeURIComponent(root),
		fragment: '',
	};
}

describe('HeadContentProvider reloadRepository', () => {
	it('clears cached HEAD content and notifies matching open documents', async () => {
		const repo = tempRepo();
		repo.write('a.txt', 'v1\n');
		commitAll(repo, 'first');
		const provider = new HeadContentProvider();
		const uri = contentUri(HEAD_SCHEME, repo.root, 'a.txt');

		await expect(provider.provideTextDocumentContent(uri as never)).resolves.toBe('v1\n');

		repo.write('a.txt', 'v2\n');
		commitAll(repo, 'second');
		const changed: unknown[] = [];
		provider.onDidChange(value => changed.push(value));
		vscodeMock.textDocuments.push({ uri });

		provider.reloadRepository(repo.root);

		expect(changed).toEqual([uri]);
		await expect(provider.provideTextDocumentContent(uri as never)).resolves.toBe('v2\n');
	});
});

describe('IndexContentProvider reloadRepository', () => {
	it('clears cached index content and notifies matching open documents', async () => {
		const repo = tempRepo();
		repo.write('a.txt', 'base\n');
		commitAll(repo, 'first');
		repo.write('a.txt', 'staged\n');
		repo.git('add', 'a.txt');
		const provider = new IndexContentProvider();
		const uri = contentUri(INDEX_SCHEME, repo.root, 'a.txt');

		await expect(provider.provideTextDocumentContent(uri as never)).resolves.toBe('staged\n');

		repo.write('a.txt', 'staged-again\n');
		repo.git('add', 'a.txt');
		const changed: unknown[] = [];
		provider.onDidChange(value => changed.push(value));
		vscodeMock.textDocuments.push({ uri });

		provider.reloadRepository(repo.root);

		expect(changed).toEqual([uri]);
		await expect(provider.provideTextDocumentContent(uri as never)).resolves.toBe('staged-again\n');
	});
});
