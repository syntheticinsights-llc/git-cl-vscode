import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { TestRepo } from '../helpers/gitRepo';
import { ConfigStore } from '../../src/server/config';
import type { EditorOpener } from '../../src/server/editor';
import { createHttpServer } from '../../src/server/routes';

export function createScanRoot(prefix = 'git-cl-web-scan-'): string {
	return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

export function initRepo(root: string): TestRepo {
	fs.mkdirSync(root, { recursive: true });
	const canonical = fs.realpathSync(root);
	const git = (...args: string[]): string =>
		execFileSync('git', args, { cwd: canonical, encoding: 'utf8', maxBuffer: 50 * 1024 * 1024 });
	git('init', '-q');
	git('symbolic-ref', 'HEAD', 'refs/heads/main');
	git('config', 'user.email', 'test@example.com');
	git('config', 'user.name', 'Test User');
	const write = (file: string, content: string | Buffer, mode?: number): void => {
		const fullPath = path.join(canonical, file);
		fs.mkdirSync(path.dirname(fullPath), { recursive: true });
		fs.writeFileSync(fullPath, content);
		if (mode !== undefined) {
			fs.chmodSync(fullPath, mode);
		}
	};
	return {
		root: canonical,
		git,
		write,
		remove: file => fs.rmSync(path.join(canonical, file), { recursive: true, force: true }),
		exists: file => fs.existsSync(path.join(canonical, file)),
		read: file => fs.readFileSync(path.join(canonical, file), 'utf8'),
		cleanup: () => fs.rmSync(canonical, { recursive: true, force: true }),
	};
}

export interface TestResponse<T> {
	status: number;
	body: T;
}

export interface TestServer {
	baseUrl: string;
	tempDir: string;
	configPath: string;
	panelFile: string;
	request<T = unknown>(method: string, route: string, body?: unknown): Promise<TestResponse<T>>;
	getText(route: string): Promise<TestResponse<string>>;
	dispose(): Promise<void>;
}

export interface TestServerOptions {
	scanRoots?: string[];
	config?: Record<string, unknown>;
	panelHtml?: string;
	env?: NodeJS.ProcessEnv;
	editorOpener?: EditorOpener;
}

export async function startTestServer(options: TestServerOptions = {}): Promise<TestServer> {
	const tempDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'git-cl-web-test-')));
	const configPath = path.join(tempDir, 'config.json');
	if (options.config) {
		fs.writeFileSync(configPath, JSON.stringify(options.config, null, 2));
	}
	const env: NodeJS.ProcessEnv = {
		...(options.scanRoots ? { GIT_CL_SCAN_ROOTS: options.scanRoots.join(',') } : {}),
		...options.env,
	};
	const configStore = new ConfigStore(configPath, env);
	const panelFile = path.join(tempDir, 'panel.html');
	if (options.panelHtml !== undefined) {
		fs.writeFileSync(panelFile, options.panelHtml);
	}
	const server = createHttpServer({ configStore, panelFile, editorOpener: options.editorOpener });
	await new Promise<void>((resolve, reject) => {
		server.once('error', reject);
		server.listen(0, '127.0.0.1', () => {
			server.removeListener('error', reject);
			resolve();
		});
	});
	const address = server.address();
	const port = typeof address === 'object' && address ? address.port : 0;
	const baseUrl = `http://127.0.0.1:${port}`;
	const request = async <T = unknown>(method: string, route: string, body?: unknown): Promise<TestResponse<T>> => {
		const response = await fetch(`${baseUrl}${route}`, {
			method,
			headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
			body: body !== undefined ? JSON.stringify(body) : undefined,
		});
		const text = await response.text();
		let parsed: unknown = text;
		try {
			parsed = JSON.parse(text);
		} catch {
			// Non-JSON responses are returned as text.
		}
		return { status: response.status, body: parsed as T };
	};
	return {
		baseUrl,
		tempDir,
		configPath,
		panelFile,
		request,
		getText: async route => {
			const response = await fetch(`${baseUrl}${route}`);
			return { status: response.status, body: await response.text() };
		},
		dispose: async () => {
			await new Promise<void>(resolve => server.close(() => resolve()));
			fs.rmSync(tempDir, { recursive: true, force: true });
		},
	};
}

export function repoQuery(repo: TestRepo | string, extra: Record<string, string> = {}): string {
	const params = new URLSearchParams({
		repo: typeof repo === 'string' ? repo : repo.root,
		...extra,
	});
	return params.toString();
}
