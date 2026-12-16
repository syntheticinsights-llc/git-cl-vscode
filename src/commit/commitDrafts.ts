import * as vscode from 'vscode';

export interface CommitDraft {
	readonly message: string;
	/** Editor session that last wrote this draft; protects newer same-repo drafts. */
	readonly ownerId?: string;
}

const DRAFTS_KEY = 'git-cl.commitDrafts';

type DraftMap = Record<string, CommitDraft>;

/** Per-repository commit message drafts, persisted independently of open editors. */
export class CommitDrafts {
	private drafts: DraftMap;
	private writes: Thenable<void> = Promise.resolve();

	constructor(private readonly state: vscode.Memento) {
		this.drafts = { ...state.get<DraftMap>(DRAFTS_KEY, {}) };
	}

	get(repoRoot: string): CommitDraft | undefined {
		return this.drafts[repoRoot];
	}

	save(repoRoot: string, draft: CommitDraft): void {
		if (draft.message.trim().length === 0) {
			this.delete(repoRoot);
			return;
		}
		this.drafts = { ...this.drafts, [repoRoot]: draft };
		this.persist();
	}

	delete(repoRoot: string): void {
		if (!(repoRoot in this.drafts)) {
			return;
		}
		const next = { ...this.drafts };
		delete next[repoRoot];
		this.drafts = next;
		this.persist();
	}

	deleteIfOwner(repoRoot: string, ownerId: string): void {
		if (this.drafts[repoRoot]?.ownerId !== ownerId) {
			return;
		}
		this.delete(repoRoot);
	}

	flush(): Promise<void> {
		return Promise.resolve(this.writes).then(() => undefined, () => undefined);
	}

	private persist(): void {
		const snapshot = { ...this.drafts };
		this.writes = this.writes
			.then(() => this.state.update(DRAFTS_KEY, snapshot))
			.then(() => undefined, () => undefined);
	}
}
