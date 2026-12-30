import * as http from 'http';
import { ConfigStore, defaultConfigPath } from './config';
import { createHttpServer } from './routes';

export const DEFAULT_HOST = '0.0.0.0';
export const DEFAULT_PORT = 47700;

export function parsePort(raw: string | undefined): number {
	if (raw === undefined || raw.trim() === '') {
		return DEFAULT_PORT;
	}
	const port = Number(raw);
	if (!Number.isInteger(port) || port < 0 || port > 65535) {
		throw new Error(`Invalid PORT: ${raw}`);
	}
	return port;
}

export interface StartedServer {
	server: http.Server;
	host: string;
	port: number;
}

export async function startServer(env: NodeJS.ProcessEnv = process.env): Promise<StartedServer> {
	const host = env.HOST?.trim() || DEFAULT_HOST;
	const port = parsePort(env.PORT);
	const server = createHttpServer({ configStore: new ConfigStore(defaultConfigPath(), env) });
	await new Promise<void>((resolve, reject) => {
		server.once('error', reject);
		server.listen(port, host, () => {
			server.removeListener('error', reject);
			resolve();
		});
	});
	const address = server.address();
	const actualPort = typeof address === 'object' && address ? address.port : port;
	return { server, host, port: actualPort };
}

if (require.main === module) {
	startServer().then(({ server, host, port }) => {
		console.log(`git-cl web server listening on http://${host}:${port}`);
		const shutdown = () => {
			server.close(() => process.exit(0));
		};
		process.on('SIGINT', shutdown);
		process.on('SIGTERM', shutdown);
	}).catch((error: unknown) => {
		console.error(`git-cl web server failed to start: ${error instanceof Error ? error.message : String(error)}`);
		process.exit(1);
	});
}
