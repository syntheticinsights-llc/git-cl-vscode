import { exec, execFile, type ExecException } from 'child_process';
import * as os from 'os';
import * as path from 'path';

export interface StagedContext {
	readonly stat: string;
	readonly diff: string;
	readonly recentLog: string;
}

export interface CommitMessageGeneratorOptions {
	readonly timeoutMs?: number;
	readonly env?: NodeJS.ProcessEnv;
	readonly promptBuilder?: (context: StagedContext) => string;
}

const DEFAULT_TIMEOUT_MS = 45_000;
const MAX_BUFFER_BYTES = 2 * 1024 * 1024;
const GIT_MAX_BUFFER_BYTES = 16 * 1024 * 1024;
const MAX_DIFF_CHARS = 24_000;
const EXTRA_PATH_DIRS = ['/opt/homebrew/bin', '/usr/local/bin'];
const DIFF_EXCLUDES = ['.', ':!*lock*', ':!*.lock', ':!*.g.dart', ':!*.freezed.dart'];

function buildEnv(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = { ...base };
	if (process.platform !== 'win32') {
		const entries = (env.PATH ?? '').split(path.delimiter).filter(Boolean);
		for (const dir of EXTRA_PATH_DIRS) {
			if (!entries.includes(dir)) {
				entries.push(dir);
			}
		}
		env.PATH = entries.join(path.delimiter);
	}
	return env;
}

function stripAnsi(text: string): string {
	return text
		.replace(/\u001B\][^\u0007]*(?:\u0007|\u001B\\)/g, '')
		.replace(/\u001B\[[0-?]*[ -/]*[@-~]/g, '');
}

function firstNonEmptyLine(text: string): string | undefined {
	for (const line of stripAnsi(text).split(/\r?\n/)) {
		const trimmed = line.trim();
		if (trimmed) {
			return trimmed;
		}
	}
	return undefined;
}

function cleanOutput(text: string): string {
	let message = stripAnsi(text).trim();
	const fenced = message.match(/^```[^\n]*\r?\n([\s\S]*?)\r?\n?```$/);
	if (fenced) {
		message = fenced[1].trim();
	}
	return message;
}

function classifyFailure(
	error: ExecException,
	stdout: string,
	stderr: string,
	timeoutMs: number
): Error {
	const code = error.code;
	if (error.killed || String(code) === 'ETIMEDOUT') {
		return new Error(`生成提交信息超时（超过 ${Math.round(timeoutMs / 1000)} 秒），请检查模型服务或命令配置。`);
	}
	if (String(code) === 'ENOENT' || Number(code) === 127) {
		return new Error('未找到生成命令，请确认已安装 opencode 或检查设置。');
	}
	const detail = firstNonEmptyLine(stderr)
		?? firstNonEmptyLine(stdout)
		?? `生成命令执行失败（退出码 ${code ?? 'unknown'}）。`;
	return new Error(detail);
}

function runGit(repo: string, args: readonly string[]): Promise<string> {
	return new Promise((resolve, reject) => {
		execFile(
			'git',
			args,
			{
				cwd: repo,
				encoding: 'utf8',
				maxBuffer: GIT_MAX_BUFFER_BYTES,
			},
			(error, stdout) => {
				if (error) {
					reject(error);
					return;
				}
				resolve(String(stdout));
			}
		);
	});
}

/** Reads only the staged index using native git; never scans the working tree. */
export async function readStagedContext(repo: string): Promise<StagedContext> {
	const [stat, filteredDiff, recentLog] = await Promise.all([
		runGit(repo, ['diff', '--cached', '--stat']),
		runGit(repo, ['diff', '--cached', '--', ...DIFF_EXCLUDES]),
		runGit(repo, ['log', '-n', '5', '--oneline']).catch(() => ''),
	]);
	let diff = (filteredDiff.trim().length > 0
		? filteredDiff
		: await runGit(repo, ['diff', '--cached'])).trim();
	if (diff.length > MAX_DIFF_CHARS) {
		diff = `${diff.slice(0, MAX_DIFF_CHARS)}\n... (diff truncated)`;
	}
	return {
		stat: stat.trim(),
		diff,
		recentLog: recentLog.trim(),
	};
}

export function buildCommitPrompt({ stat, diff, recentLog }: StagedContext): string {
	const sections = [
		'Write a commit message for the staged changes below.',
		'',
		'Rules:',
		'- Output only an English Conventional Commits message. Do not wrap it in Markdown code fences or quotes, and do not add any explanation or prefix.',
		'- Keep the first line concise (at most 72 characters), imperative mood, no trailing period. Use a single line for small changes; for larger changes, add a blank line followed by 2-4 short bullet points.',
		'- Base the message strictly on the staged diff; ignore unstaged changes and do not invent details.',
	];
	if (recentLog) {
		sections.push('', 'Recent commits:', recentLog);
	}
	sections.push('', 'Staged stat:', stat || '(no stat)', '', 'Staged diff:', diff || '(empty diff)', '');
	return sections.join('\n');
}

function runCommand(
	command: string,
	env: NodeJS.ProcessEnv,
	timeoutMs: number,
	prompt: string
): Promise<{ stdout: string; stderr: string }> {
	return new Promise((resolve, reject) => {
		const child = exec(
			command,
			{
				cwd: os.tmpdir(),
				env,
				timeout: timeoutMs,
				maxBuffer: MAX_BUFFER_BYTES,
				encoding: 'utf8',
			},
			(error, stdout, stderr) => {
				if (error) {
					reject(classifyFailure(error, stdout, stderr, timeoutMs));
					return;
				}
				resolve({ stdout, stderr });
			}
		);
		child.stdin?.on('error', () => undefined);
		child.stdin?.end(prompt);
	});
}

/**
 * Runs a user-configurable command in the OS temp directory, piping the staged diff prompt through
 * stdin and returning cleaned stdout as a commit message. Never commits.
 */
export async function generateCommitMessage(
	repo: string,
	command: string,
	options: CommitMessageGeneratorOptions = {}
): Promise<string> {
	const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	const context = await readStagedContext(repo);
	const prompt = (options.promptBuilder ?? buildCommitPrompt)(context);
	const { stdout } = await runCommand(command, buildEnv(options.env ?? process.env), timeoutMs, prompt);
	const message = cleanOutput(stdout);
	if (!message) {
		throw new Error('生成命令未返回任何内容。');
	}
	return message;
}
