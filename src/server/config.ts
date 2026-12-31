import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { writeFileAtomic } from '../core/atomicFile';

export interface WebConfig {
	editorUrlTemplate: string;
	scanRoots: string[];
	favorites: string[];
	openInCurrentWindow: boolean;
	commitMessageCommand: string;
}

export const DEFAULT_EDITOR_URL_TEMPLATE = 'vscode://vscode-remote/ssh-remote+watson@mini-fast/{path}:{line}';
export const DEFAULT_SCAN_ROOT = '~/Dev/GitHub';
export const DEFAULT_COMMIT_MESSAGE_COMMAND = 'opencode run --archived';

export function defaultConfigPath(): string {
	return path.join(os.homedir(), '.git-cl-web', 'config.json');
}

export function expandHomePath(input: string): string {
	if (input === '~') {
		return os.homedir();
	}
	if (input.startsWith('~/')) {
		return path.join(os.homedir(), input.slice(2));
	}
	return input;
}

function nonEmptyString(value: unknown): string | undefined {
	return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
}

function nonEmptyStringArray(value: unknown): string[] | undefined {
	if (!Array.isArray(value)) {
		return undefined;
	}
	const items = value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
		.map(item => item.trim());
	return items.length > 0 ? items : undefined;
}

function stringArray(value: unknown): string[] | undefined {
	if (!Array.isArray(value)) {
		return undefined;
	}
	return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
		.map(item => item.trim());
}

function envScanRoots(env: NodeJS.ProcessEnv): string[] | undefined {
	const raw = env.GIT_CL_SCAN_ROOTS;
	if (!raw) {
		return undefined;
	}
	const roots = raw.split(',').map(root => root.trim()).filter(Boolean);
	return roots.length > 0 ? roots : undefined;
}

function sameFavorite(entry: string, canonicalRepo: string): boolean {
	if (entry === canonicalRepo) {
		return true;
	}
	try {
		return fs.realpathSync.native(path.resolve(expandHomePath(entry))) === canonicalRepo;
	} catch {
		return false;
	}
}

export class ConfigStore {
	constructor(
		private readonly filePath: string = defaultConfigPath(),
		private readonly env: NodeJS.ProcessEnv = process.env
	) {}

	read(): WebConfig {
		const stored = this.readStored();
		return {
			editorUrlTemplate: nonEmptyString(stored.editorUrlTemplate) ?? DEFAULT_EDITOR_URL_TEMPLATE,
			scanRoots: nonEmptyStringArray(stored.scanRoots) ?? envScanRoots(this.env) ?? [DEFAULT_SCAN_ROOT],
			favorites: stringArray(stored.favorites) ?? [],
			openInCurrentWindow: typeof stored.openInCurrentWindow === 'boolean' ? stored.openInCurrentWindow : true,
			commitMessageCommand: nonEmptyString(stored.commitMessageCommand)
				?? nonEmptyString(this.env.GIT_CL_COMMIT_MESSAGE_COMMAND)
				?? DEFAULT_COMMIT_MESSAGE_COMMAND,
		};
	}

	updateSettings(patch: {
		editorUrlTemplate?: string;
		scanRoots?: string[];
		openInCurrentWindow?: boolean;
		commitMessageCommand?: string;
	}): WebConfig {
		const stored = this.readStored();
		const next: WebConfig = {
			editorUrlTemplate: patch.editorUrlTemplate
				?? nonEmptyString(stored.editorUrlTemplate)
				?? DEFAULT_EDITOR_URL_TEMPLATE,
			scanRoots: patch.scanRoots
				?? nonEmptyStringArray(stored.scanRoots)
				?? envScanRoots(this.env)
				?? [DEFAULT_SCAN_ROOT],
			favorites: stringArray(stored.favorites) ?? [],
			openInCurrentWindow: patch.openInCurrentWindow
				?? (typeof stored.openInCurrentWindow === 'boolean' ? stored.openInCurrentWindow : true),
			commitMessageCommand: nonEmptyString(patch.commitMessageCommand)
				?? nonEmptyString(stored.commitMessageCommand)
				?? nonEmptyString(this.env.GIT_CL_COMMIT_MESSAGE_COMMAND)
				?? DEFAULT_COMMIT_MESSAGE_COMMAND,
		};
		this.write(next);
		return this.read();
	}

	setFavorite(canonicalRepo: string, favorite: boolean): WebConfig {
		const stored = this.readStored();
		const current = this.read();
		const remaining = current.favorites.filter(entry => !sameFavorite(entry, canonicalRepo));
		const favorites = favorite ? [...remaining, canonicalRepo] : remaining;
		const next: WebConfig = {
			editorUrlTemplate: nonEmptyString(stored.editorUrlTemplate) ?? current.editorUrlTemplate,
			scanRoots: nonEmptyStringArray(stored.scanRoots) ?? current.scanRoots,
			favorites,
			openInCurrentWindow: typeof stored.openInCurrentWindow === 'boolean' ? stored.openInCurrentWindow : current.openInCurrentWindow,
			commitMessageCommand: nonEmptyString(stored.commitMessageCommand) ?? current.commitMessageCommand,
		};
		this.write(next);
		return this.read();
	}

	private readStored(): Record<string, unknown> {
		try {
			const parsed: unknown = JSON.parse(fs.readFileSync(this.filePath, 'utf-8'));
			return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
				? parsed as Record<string, unknown>
				: {};
		} catch {
			return {};
		}
	}

	private write(config: WebConfig): void {
		const payload = {
			editorUrlTemplate: config.editorUrlTemplate,
			scanRoots: config.scanRoots,
			favorites: config.favorites,
			openInCurrentWindow: config.openInCurrentWindow,
			commitMessageCommand: config.commitMessageCommand,
		};
		writeFileAtomic(this.filePath, JSON.stringify(payload, null, 2) + '\n');
	}
}
