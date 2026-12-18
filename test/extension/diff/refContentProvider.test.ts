import { afterEach, describe, expect, it, vi } from 'vitest';
import { commitAll, createTestRepo, TestRepo } from '../../helpers/gitRepo';

vi.mock('vscode', () => {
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
	}
	class CancellationError extends Error {}
	return {
		EventEmitter,
		CancellationError,
		Uri: { from: (value: unknown) => value },
	};
});

import { ArchiveRefContentProvider } from '../../../src/extension/diff/refContentProvider';

const temps: TestRepo[] = [];

afterEach(() => {
	while (temps.length > 0) {
		temps.pop()?.cleanup();
	}
});

function contentUri(repo: string, sha: string, filePath: string): any {
	return {
		path: `/${filePath}`,
		fragment: '',
		query: encodeURIComponent(JSON.stringify({ repo, sha })),
	};
}

describe('ArchiveRefContentProvider', () => {
	it('rejects failed reads without caching them so a later attempt can succeed', async () => {
		const repo = createTestRepo('git-cl-ref-provider-');
		temps.push(repo);
		const provider = new ArchiveRefContentProvider();
		const uri = contentUri(repo.root, 'HEAD', 'a.txt');

		await expect(provider.provideTextDocumentContent(uri)).rejects.toThrow(/Failed to read archived content/);

		repo.write('a.txt', 'content\n');
		commitAll(repo, 'initial');
		await expect(provider.provideTextDocumentContent(uri)).resolves.toBe('content\n');
	});
});
