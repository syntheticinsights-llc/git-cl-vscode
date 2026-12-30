import * as fs from 'fs';
import * as http from 'http';
import * as path from 'path';
import { ApiError, ApiHost, ApiResponse, dispatchApi, failureResponse } from './api';
import { ConfigStore } from './config';
import { openFileInCurrentWindow, type EditorOpener } from './editor';
import { listRepoSummaries, resolveRepo } from './repos';

export { ApiError } from './api';

export interface ServerOptions {
	configStore?: ConfigStore;
	panelFile?: string;
	editorOpener?: EditorOpener;
}

const MAX_BODY_BYTES = 1024 * 1024;

function htmlEscape(text: string): string {
	return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

async function servePanel(res: http.ServerResponse, panelFile: string): Promise<void> {
	let html: string;
	try {
		html = await fs.promises.readFile(panelFile, 'utf-8');
	} catch {
		html = `<!doctype html><html><head><meta charset="utf-8"><title>git-cl web</title></head>`
			+ `<body><h1>git-cl web 面板尚未构建</h1>`
			+ `<p>请先构建前端面板以生成 <code>dist/panel.html</code>（期望路径：${htmlEscape(panelFile)}）。</p></body></html>`;
	}
	res.writeHead(200, {
		'Content-Type': 'text/html; charset=utf-8',
		'Cache-Control': 'no-store',
	});
	res.end(html);
}

async function readJsonBody(req: http.IncomingMessage): Promise<unknown> {
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of req) {
		const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
		size += buffer.length;
		if (size > MAX_BODY_BYTES) {
			throw new ApiError(413, 'Request body is too large.');
		}
		chunks.push(buffer);
	}
	const text = Buffer.concat(chunks).toString('utf-8').trim();
	if (!text) {
		return undefined;
	}
	try {
		return JSON.parse(text);
	} catch {
		throw new ApiError(400, 'Invalid JSON body.');
	}
}

function sendApiResponse(res: http.ServerResponse, response: ApiResponse): void {
	res.writeHead(response.status, {
		'Content-Type': 'application/json; charset=utf-8',
		'Cache-Control': 'no-store',
	});
	res.end(JSON.stringify(response.body));
}

function createHttpHost(configStore: ConfigStore, editorOpener: EditorOpener): ApiHost {
	return {
		listRepos: () => listRepoSummaries(configStore.read()),
		resolveRepo: input => resolveRepo(configStore.read(), input),
		setFavorite: (repo, favorite) => ({ favorites: configStore.setFavorite(repo, favorite).favorites }),
		readSettings: () => configStore.read(),
		updateSettings: patch => configStore.updateSettings(patch),
		openFile: request => editorOpener(request),
	};
}

export function createHttpServer(options: ServerOptions = {}): http.Server {
	const configStore = options.configStore ?? new ConfigStore();
	const panelFile = options.panelFile ?? path.resolve(__dirname, 'panel.html');
	const editorOpener = options.editorOpener ?? (request => openFileInCurrentWindow(request));
	const host = createHttpHost(configStore, editorOpener);
	return http.createServer((req, res) => {
		void (async () => {
			const method = req.method ?? 'GET';
			const url = new URL(req.url ?? '/', 'http://localhost');
			if (method === 'GET' && url.pathname === '/') {
				await servePanel(res, panelFile);
				return;
			}
			const body = method === 'GET' || method === 'HEAD' ? undefined : await readJsonBody(req);
			const response = await dispatchApi({
				method,
				pathname: url.pathname,
				query: url.searchParams,
				body,
			}, host);
			sendApiResponse(res, response);
		})().catch((error: unknown) => {
			if (res.headersSent) {
				res.end();
				return;
			}
			sendApiResponse(res, failureResponse(error));
		});
	});
}
