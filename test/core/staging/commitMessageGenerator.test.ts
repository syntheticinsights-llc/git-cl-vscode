import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { generateCommitMessage, readStagedContext } from '../../../src/core/staging/commitMessageGenerator';

const createdDirs: string[] = [];

function git(repo: string, ...args: string[]): string {
	return execFileSync('git', args, {
		cwd: repo,
		encoding: 'utf8',
		maxBuffer: 16 * 1024 * 1024,
	});
}

function writeFile(repo: string, file: string, content: string): void {
	const fullPath = path.join(repo, file);
	fs.mkdirSync(path.dirname(fullPath), { recursive: true });
	fs.writeFileSync(fullPath, content);
}

function createRepo(): string {
	const repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'git-cl-commit-gen-')));
	createdDirs.push(repo);
	git(repo, 'init', '-q');
	git(repo, 'symbolic-ref', 'HEAD', 'refs/heads/main');
	git(repo, 'config', 'user.email', 'test@example.com');
	git(repo, 'config', 'user.name', 'Test User');
	return repo;
}

function commitAll(repo: string, message: string): void {
	git(repo, 'add', '-A');
	git(repo, 'commit', '-q', '-m', message);
}

function repoWithStagedChange(): string {
	const repo = createRepo();
	writeFile(repo, 'a.txt', 'base a\n');
	writeFile(repo, 'b.txt', 'base b\n');
	commitAll(repo, 'initial commit');
	writeFile(repo, 'a.txt', 'staged change\n');
	git(repo, 'add', 'a.txt');
	writeFile(repo, 'b.txt', 'UNSTAGED_SECRET_CONTENT\n');
	return repo;
}

function stdinEval(body: string): string {
	const source = [
		"let input = '';",
		"process.stdin.setEncoding('utf8');",
		"process.stdin.on('data', (chunk) => { input += chunk; });",
		`process.stdin.on('end', () => { ${body} });`,
	].join(' ');
	return `${JSON.stringify(process.execPath)} -e ${JSON.stringify(source)}`;
}

afterEach(() => {
	while (createdDirs.length > 0) {
		fs.rmSync(createdDirs.pop()!, { recursive: true, force: true });
	}
});

describe('generateCommitMessage', () => {
	it('pipes staged context through stdin without leaking unstaged changes', async () => {
		const repo = repoWithStagedChange();
		const prompt = await generateCommitMessage(repo, stdinEval('process.stdout.write(input)'));
		expect(prompt).toContain('staged change');
		expect(prompt).toContain('a.txt');
		expect(prompt).toContain('initial commit');
		expect(prompt).not.toContain('UNSTAGED_SECRET_CONTENT');
	});

	it('runs the command from the OS temp directory and returns multi-line stdout', async () => {
		const repo = repoWithStagedChange();
		const command = stdinEval(
			"process.stdout.write(process.cwd() + '\\n' + (input.includes('staged change') ? 'has-staged' : 'no-staged') + '\\n' + 'second line')"
		);
		const output = await generateCommitMessage(repo, command);
		const [cwdLine, flag, second] = output.split('\n');
		expect(fs.realpathSync(cwdLine!)).toBe(fs.realpathSync(os.tmpdir()));
		expect(fs.realpathSync(cwdLine!)).not.toBe(fs.realpathSync(repo));
		expect(flag).toBe('has-staged');
		expect(second).toBe('second line');
	});

	it('strips ANSI codes and a wrapping markdown code fence', async () => {
		const repo = repoWithStagedChange();
		const command = stdinEval(
			"process.stdout.write(String.fromCharCode(27) + '[32m' + String.fromCharCode(96, 96, 96) + 'markdown\\nfeat: clean output\\n\\n- bullet one\\n' + String.fromCharCode(96, 96, 96) + String.fromCharCode(27) + '[0m')"
		);
		await expect(generateCommitMessage(repo, command)).resolves.toBe('feat: clean output\n\n- bullet one');
	});

	it('appends Homebrew and local binaries to PATH on non-Windows platforms', async () => {
		const repo = repoWithStagedChange();
		const command = stdinEval("process.stdout.write(process.env.PATH || '')");
		const output = await generateCommitMessage(repo, command, {
			env: { ...process.env, PATH: '/usr/bin:/bin' },
		});
		const entries = output.split(path.delimiter);
		expect(entries).toContain('/opt/homebrew/bin');
		expect(entries).toContain('/usr/local/bin');
	});

	it('surfaces the first stderr line on non-zero exit', async () => {
		const repo = repoWithStagedChange();
		const command = stdinEval(
			"process.stderr.write('fatal: model service unavailable\\nsecond line\\n'); process.exit(3)"
		);
		await expect(generateCommitMessage(repo, command)).rejects.toThrow('fatal: model service unavailable');
	});

	it('rejects empty output with a clear message', async () => {
		const repo = repoWithStagedChange();
		const command = stdinEval("process.stdout.write('   \\n  ')");
		await expect(generateCommitMessage(repo, command)).rejects.toThrow('未返回任何内容');
	});

	it('rejects with a timeout message when the command is killed', async () => {
		const repo = repoWithStagedChange();
		const command = stdinEval('setTimeout(() => {}, 5000)');
		await expect(generateCommitMessage(repo, command, { timeoutMs: 150 })).rejects.toThrow('超时');
	});

	it('rejects with a missing-command message on exit 127', async () => {
		const repo = repoWithStagedChange();
		await expect(generateCommitMessage(repo, 'git-cl-command-that-does-not-exist-xyz'))
			.rejects.toThrow('未找到生成命令');
	});

	it('falls back to the full staged diff when only lockfiles are staged', async () => {
		const repo = createRepo();
		writeFile(repo, 'src.ts', 'base\n');
		commitAll(repo, 'initial');
		writeFile(repo, 'package-lock.json', '{"name":"lock-alpha"}\n');
		git(repo, 'add', 'package-lock.json');
		const context = await readStagedContext(repo);
		expect(context.diff).toContain('package-lock.json');
		expect(context.diff).toContain('lock-alpha');
		const prompt = await generateCommitMessage(repo, stdinEval('process.stdout.write(input)'));
		expect(prompt).toContain('lock-alpha');
	});

	it('truncates oversized staged diffs with a notice', async () => {
		const repo = createRepo();
		writeFile(repo, 'big.txt', 'base\n');
		commitAll(repo, 'initial');
		writeFile(repo, 'big.txt', `${'x'.repeat(30_000)}\n`);
		git(repo, 'add', 'big.txt');
		const context = await readStagedContext(repo);
		const notice = '\n... (diff truncated)';
		expect(context.diff.endsWith(notice)).toBe(true);
		expect(context.diff.length).toBe(24_000 + notice.length);
	});
});
