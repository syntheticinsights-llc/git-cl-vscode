import * as fs from 'fs';
import * as net from 'net';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import {
	defaultSocketDirs,
	findRemoteCliScripts,
	listIpcSockets,
	openFileInCurrentWindow,
} from '../../src/server/editor';

const tempDirs: string[] = [];
const servers: net.Server[] = [];

afterEach(async () => {
	while (servers.length > 0) {
		const server = servers.pop()!;
		await new Promise<void>(resolve => server.close(() => resolve()));
	}
	while (tempDirs.length > 0) {
		fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
	}
});

function makeTempDir(): string {
	const dir = fs.mkdtempSync('/tmp/git-cl-editor-');
	tempDirs.push(dir);
	return dir;
}

function touchFile(filePath: string, mtime: string): void {
	fs.mkdirSync(path.dirname(filePath), { recursive: true });
	fs.writeFileSync(filePath, '#!/bin/sh\n');
	const date = new Date(mtime);
	fs.utimesSync(filePath, date, date);
}

async function createUnixSocket(socketPath: string, mtime: string): Promise<void> {
	const server = net.createServer();
	servers.push(server);
	await new Promise<void>((resolve, reject) => {
		server.once('error', reject);
		server.listen(socketPath, () => resolve());
	});
	const date = new Date(mtime);
	fs.utimesSync(socketPath, date, date);
}

describe('editor discovery', () => {
	it('finds remote-cli scripts in both server layouts, newest first', () => {
		const home = makeTempDir();
		const serversRoot = path.join(home, '.vscode-server', 'cli', 'servers');
		const older = path.join(serversRoot, 'Stable-old', 'server', 'bin', 'remote-cli', 'code');
		const newest = path.join(serversRoot, 'Stable-new', 'server', 'bin', 'remote-cli', 'code');
		const legacy = path.join(home, '.vscode-server', 'bin', 'abc123', 'bin', 'remote-cli', 'code');
		touchFile(older, '2026-01-01T00:00:00Z');
		touchFile(newest, '2026-03-01T00:00:00Z');
		touchFile(legacy, '2026-02-01T00:00:00Z');
		fs.mkdirSync(path.join(serversRoot, 'Stable-empty'), { recursive: true });

		expect(findRemoteCliScripts(home)).toEqual([newest, legacy, older]);
		expect(findRemoteCliScripts(path.join(home, 'missing'))).toEqual([]);
	});

	it('lists only unix socket files, deduplicated and newest first', async () => {
		const dir = makeTempDir();
		const older = path.join(dir, 'vscode-ipc-old.sock');
		const newer = path.join(dir, 'vscode-ipc-new.sock');
		await createUnixSocket(older, '2026-01-01T00:00:00Z');
		await createUnixSocket(newer, '2026-02-01T00:00:00Z');
		touchFile(path.join(dir, 'vscode-ipc-file.sock'), '2026-03-01T00:00:00Z');
		touchFile(path.join(dir, 'unrelated.sock'), '2026-03-01T00:00:00Z');

		expect(listIpcSockets([dir, dir, path.join(dir, 'missing')])).toEqual([newer, older]);
		expect(defaultSocketDirs({ TMPDIR: '/custom-tmp' })).toEqual(expect.arrayContaining(['/custom-tmp', '/tmp']));
		expect(new Set(defaultSocketDirs({ TMPDIR: '/tmp' })).size).toBe(defaultSocketDirs({ TMPDIR: '/tmp' }).length);
	});
});

describe('opening in the current window', () => {
	it('uses the newest CLI and first accepting socket with reuse-window goto args', async () => {
		const calls: Array<{ cli: string; args: readonly string[]; socket: string }> = [];
		const result = await openFileInCurrentWindow(
			{ filePath: '/repo/file.ts', line: 42 },
			{
				cliScripts: ['/cli/newest', '/cli/older'],
				sockets: ['/sock/newest', '/sock/older'],
				execute: async (cli, args, socket) => {
					calls.push({ cli, args, socket });
					return true;
				},
			}
		);
		expect(result).toEqual({ opened: true });
		expect(calls).toEqual([
			{ cli: '/cli/newest', args: ['--reuse-window', '--goto', '/repo/file.ts:42'], socket: '/sock/newest' },
		]);
	});

	it('falls through failed or timed-out sockets in newest-first order', async () => {
		const tried: string[] = [];
		const result = await openFileInCurrentWindow(
			{ filePath: '/repo/file.ts', line: 1 },
			{
				cliScripts: ['/cli'],
				sockets: ['/sock/stale', '/sock/timed-out', '/sock/live'],
				execute: async (_cli, _args, socket) => {
					tried.push(socket);
					return socket === '/sock/live';
				},
			}
		);
		expect(result).toEqual({ opened: true });
		expect(tried).toEqual(['/sock/stale', '/sock/timed-out', '/sock/live']);
	});

	it('degrades when the CLI, sockets, or all sockets are unavailable', async () => {
		let executed = 0;
		const execute = async (): Promise<boolean> => {
			executed += 1;
			return false;
		};
		expect(await openFileInCurrentWindow({ filePath: '/a', line: 1 }, { cliScripts: [], sockets: ['/s'], execute }))
			.toMatchObject({ opened: false });
		expect(await openFileInCurrentWindow({ filePath: '/a', line: 1 }, { cliScripts: ['/c'], sockets: [], execute }))
			.toMatchObject({ opened: false });
		const exhausted = await openFileInCurrentWindow(
			{ filePath: '/a', line: 1 },
			{ cliScripts: ['/c'], sockets: ['/s1', '/s2'], execute }
		);
		expect(exhausted.opened).toBe(false);
		expect(exhausted.reason).toBeTruthy();
		expect(executed).toBe(2);
	});
});
