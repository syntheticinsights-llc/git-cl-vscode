import { execFile } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

export const OPEN_TIMEOUT_MS = 2500;

export interface EditorOpenRequest {
	readonly filePath: string;
	readonly line: number;
}

export interface EditorOpenResult {
	readonly opened: boolean;
	readonly reason?: string;
}

export interface EditorDeps {
	readonly cliScripts: readonly string[];
	readonly sockets: readonly string[];
	readonly execute: (cliPath: string, args: readonly string[], socketPath: string) => Promise<boolean>;
}

export type EditorOpener = (request: EditorOpenRequest) => Promise<EditorOpenResult>;

function filesByMtimeDescending(candidates: readonly string[]): string[] {
	return candidates
		.map(candidate => {
			try {
				const stats = fs.statSync(candidate);
				return stats.isFile() ? { candidate, mtimeMs: stats.mtimeMs } : null;
			} catch {
				return null;
			}
		})
		.filter((entry): entry is { candidate: string; mtimeMs: number } => entry !== null)
		.sort((left, right) => right.mtimeMs - left.mtimeMs || right.candidate.localeCompare(left.candidate))
		.map(entry => entry.candidate);
}

/** Locates the newest VS Code remote CLI shipped with the server installed on this host. */
export function findRemoteCliScripts(homeDir: string = os.homedir()): string[] {
	const bases: Array<{ root: string; suffix: string[] }> = [
		{ root: path.join(homeDir, '.vscode-server', 'cli', 'servers'), suffix: ['server', 'bin', 'remote-cli', 'code'] },
		{ root: path.join(homeDir, '.vscode-server', 'bin'), suffix: ['bin', 'remote-cli', 'code'] },
	];
	const candidates: string[] = [];
	for (const { root, suffix } of bases) {
		let entries: fs.Dirent[];
		try {
			entries = fs.readdirSync(root, { withFileTypes: true });
		} catch {
			continue;
		}
		for (const entry of entries) {
			candidates.push(path.join(root, entry.name, ...suffix));
		}
	}
	return filesByMtimeDescending([...new Set(candidates)]);
}

export function defaultSocketDirs(env: NodeJS.ProcessEnv = process.env): string[] {
	const dirs = new Set<string>();
	if (env.TMPDIR) {
		dirs.add(env.TMPDIR);
	}
	dirs.add(os.tmpdir());
	dirs.add('/tmp');
	return [...dirs];
}

/** Lists Unix sockets the remote server exposes to integrated terminals, newest first. */
export function listIpcSockets(dirs: readonly string[] = defaultSocketDirs()): string[] {
	const seen = new Set<string>();
	const entries: Array<{ candidate: string; mtimeMs: number }> = [];
	for (const dir of dirs) {
		let names: string[];
		try {
			names = fs.readdirSync(dir);
		} catch {
			continue;
		}
		for (const name of names) {
			if (!name.startsWith('vscode-ipc-') || !name.endsWith('.sock')) {
				continue;
			}
			const candidate = path.join(dir, name);
			if (seen.has(candidate)) {
				continue;
			}
			seen.add(candidate);
			try {
				const stats = fs.statSync(candidate);
				if (stats.isSocket()) {
					entries.push({ candidate, mtimeMs: stats.mtimeMs });
				}
			} catch {
				// A socket removed between readdir and stat is simply skipped.
			}
		}
	}
	return entries
		.sort((left, right) => right.mtimeMs - left.mtimeMs || right.candidate.localeCompare(left.candidate))
		.map(entry => entry.candidate);
}

function executeCli(cliPath: string, args: readonly string[], socketPath: string): Promise<boolean> {
	return new Promise(resolve => {
		execFile(
			cliPath,
			[...args],
			{
				env: { ...process.env, VSCODE_IPC_HOOK_CLI: socketPath },
				timeout: OPEN_TIMEOUT_MS,
				killSignal: 'SIGKILL',
				maxBuffer: 64 * 1024,
			},
			error => resolve(error === null)
		);
	});
}

/**
 * Opens a file in the active VS Code remote window through its IPC socket. Stale sockets fail
 * fast, so candidates are tried newest first until one accepts the request.
 */
export async function openFileInCurrentWindow(
	request: EditorOpenRequest,
	deps?: Partial<EditorDeps>
): Promise<EditorOpenResult> {
	const cliScripts = deps?.cliScripts ?? findRemoteCliScripts();
	const sockets = deps?.sockets ?? listIpcSockets();
	const execute = deps?.execute ?? executeCli;
	if (cliScripts.length === 0) {
		return { opened: false, reason: '未找到 VS Code remote-cli' };
	}
	if (sockets.length === 0) {
		return { opened: false, reason: '没有可用的 VS Code IPC socket' };
	}
	const args = ['--reuse-window', '--goto', `${request.filePath}:${request.line}`];
	const cli = cliScripts[0];
	for (const socket of sockets) {
		if (await execute(cli, args, socket)) {
			return { opened: true };
		}
	}
	return { opened: false, reason: '没有活跃的 VS Code 窗口接受请求' };
}
