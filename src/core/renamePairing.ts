import { execFile } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { GitStatusMap } from './gitUtils';
import { MAX_BYTES, LineStats, countLines } from './untrackedStats';

/**
 * Git only reports a rename once both sides are staged; a move made by external
 * tools stays a ` D` plus a `??`, and git never pairs them. [detectRenamePairs]
 * finds those moves so the views show one "new ← old" row. Read-only: the index
 * is never touched.
 */

export interface RenamePairing {
	renames: Map<string, string>;
	/**
	 * New path → old→new line numbers, overriding the raw untracked counts so a
	 * moved row shows what the move itself changed. Identical moves carry zeros,
	 * which the views render as no stat at all.
	 */
	lineStats: Map<string, LineStats>;
}

export interface RenamePairCandidate {
	originPath: string;
	newPath: string;
	/** Surviving share of the old file (0–1) and the old→new line delta it implies. */
	similarity: number;
	lineStats: LineStats;
}

/** git pairs a move when this much of the old file survives; same default as `git diff -M50%`. */
const RENAME_MIN_SIMILARITY = 0.5;
/** Upper bound on origin×new similarity probes per refresh; beyond it only same-basename pairs are tried. */
const MAX_SIMILARITY_CHECKS = 200;

export interface RenamePairingOptions {
	/** Polled between probes; once true, remaining files are left unread. */
	isCancelled?: () => boolean;
	/** Overrides the default file readers in tests. */
	readOrigin?: (filePath: string) => Promise<Buffer | undefined>;
	readNew?: (filePath: string) => Promise<Buffer | undefined>;
}

export interface RenamePairPlan {
	originPath: string;
	news: string[];
}

/**
 * Picks which origin/news pairs to compare before touching HEAD or disk. Small
 * sets compare every pair; larger ones fall back to same-basename pairs, and
 * origins without a candidate are dropped so they never trigger a `git show`.
 */
export function planRenamePairCandidates(
	origins: readonly string[],
	news: readonly string[]
): RenamePairPlan[] {
	if (origins.length * news.length <= MAX_SIMILARITY_CHECKS) {
		return origins.map(originPath => ({ originPath, news: [...news] }));
	}
	const newsByBasename = new Map<string, string[]>();
	for (const newPath of news) {
		const basename = path.basename(newPath);
		const matches = newsByBasename.get(basename);
		if (matches) {
			matches.push(newPath);
		} else {
			newsByBasename.set(basename, [newPath]);
		}
	}
	const plan: RenamePairPlan[] = [];
	for (const originPath of origins) {
		const matches = newsByBasename.get(path.basename(originPath));
		if (matches) {
			plan.push({ originPath, news: matches });
		}
	}
	return plan;
}

/** Loads each path once per refresh, sharing one result across concurrent probes. */
function memoize<T>(load: (filePath: string) => Promise<T | undefined>) {
	const cache = new Map<string, Promise<T | undefined>>();
	return (filePath: string): Promise<T | undefined> => {
		let pending = cache.get(filePath);
		if (!pending) {
			pending = load(filePath);
			cache.set(filePath, pending);
		}
		return pending;
	};
}

/**
 * Pairs deletions with untracked additions carrying the same content or enough
 * of it; the views merge pairs that share a changelist into one renamed row.
 * [knownRenames] origins are excluded so a git rename's delete half is never
 * paired again.
 */
export async function detectRenamePairs(
	status: GitStatusMap,
	knownRenames: ReadonlyMap<string, string>,
	gitRoot: string,
	options: RenamePairingOptions = {}
): Promise<RenamePairing> {
	const renames = new Map<string, string>();
	const lineStats = new Map<string, LineStats>();
	const cancelled = () => options.isCancelled?.() ?? false;
	const movedOrigins = new Set(knownRenames.values());
	const origins: string[] = [];
	const news: string[] = [];
	for (const [filePath, code] of status) {
		if (code === '??') {
			news.push(filePath);
		} else if ((code === ' D' || code === 'D ') && !movedOrigins.has(filePath)) {
			origins.push(filePath);
		}
	}
	if (origins.length === 0 || news.length === 0) {
		return { renames, lineStats };
	}

	const plan = planRenamePairCandidates(origins, news);
	if (plan.length === 0) {
		return { renames, lineStats };
	}

	const readOrigin = memoize(options.readOrigin ?? (filePath => gitShowHead(gitRoot, filePath)));
	const readNew = memoize(options.readNew ?? (filePath => readSmallFile(gitRoot, filePath)));

	const candidates: RenamePairCandidate[] = [];
	for (const { originPath, news: probeNews } of plan) {
		if (cancelled()) {
			return { renames, lineStats };
		}
		const originBuffer = await readOrigin(originPath);
		if (cancelled()) {
			return { renames, lineStats };
		}
		if (originBuffer === undefined) {
			continue;
		}
		const originLines = countLines(originBuffer);
		if (originLines === undefined || originLines === 0) {
			continue;
		}
		const originText = originBuffer.toString('utf8');
		for (const newPath of probeNews) {
			if (cancelled()) {
				return { renames, lineStats };
			}
			const newBuffer = await readNew(newPath);
			if (cancelled()) {
				return { renames, lineStats };
			}
			if (newBuffer === undefined) {
				continue;
			}
			if (originBuffer.equals(newBuffer)) {
				candidates.push({ originPath, newPath, similarity: 1, lineStats: { additions: 0, deletions: 0 } });
				continue;
			}
			const newLines = countLines(newBuffer);
			if (newLines === undefined) {
				continue;
			}
			const common = commonLineCount(originText, newBuffer.toString('utf8'));
			candidates.push({
				originPath,
				newPath,
				similarity: similarityFromLineCounts(originLines, newLines, common),
				lineStats: { additions: newLines - common, deletions: originLines - common },
			});
		}
	}

	for (const pair of assignRenamePairs(candidates)) {
		renames.set(pair.newPath, pair.originPath);
		lineStats.set(pair.newPath, pair.lineStats);
	}
	return { renames, lineStats };
}

/** Best similarity wins; a path already paired on either side is out. */
export function assignRenamePairs(candidates: readonly RenamePairCandidate[]): RenamePairCandidate[] {
	const eligible = candidates
		.filter(candidate => candidate.similarity >= RENAME_MIN_SIMILARITY)
		.sort((a, b) => b.similarity - a.similarity);
	const pairedOrigins = new Set<string>();
	const pairedNews = new Set<string>();
	const picked: RenamePairCandidate[] = [];
	for (const candidate of eligible) {
		if (pairedOrigins.has(candidate.originPath) || pairedNews.has(candidate.newPath)) {
			continue;
		}
		pairedOrigins.add(candidate.originPath);
		pairedNews.add(candidate.newPath);
		picked.push(candidate);
	}
	return picked;
}

/** git's similarity index: surviving lines over the larger of the two line counts. */
export function similarityFromLineCounts(originLines: number, newLines: number, commonLines: number): number {
	const total = Math.max(originLines, newLines);
	return total === 0 ? 0 : commonLines / total;
}

/** Lines present in both texts, counted as multisets so duplicates cannot inflate the share. */
function commonLineCount(originText: string, newText: string): number {
	const remaining = new Map<string, number>();
	for (const line of splitLines(originText)) {
		remaining.set(line, (remaining.get(line) ?? 0) + 1);
	}
	let common = 0;
	for (const line of splitLines(newText)) {
		const left = remaining.get(line) ?? 0;
		if (left > 0) {
			common++;
			remaining.set(line, left - 1);
		}
	}
	return common;
}

/** Splits like [countLines] counts: the newline at the end of the file opens no extra line. */
function splitLines(text: string): string[] {
	const withoutTrailing = text.endsWith('\n') ? text.slice(0, -1) : text;
	return withoutTrailing === '' ? [] : withoutTrailing.split('\n');
}

/** The deleted side of a pair exists only in HEAD; undefined when it never got committed. */
function gitShowHead(gitRoot: string, filePath: string): Promise<Buffer | undefined> {
	return new Promise(resolve => {
		execFile(
			'git',
			['show', `HEAD:${filePath}`],
			{ cwd: gitRoot, maxBuffer: MAX_BYTES, encoding: 'buffer' },
			(error, stdout) => {
				resolve(error ? undefined : stdout);
			}
		);
	});
}

async function readSmallFile(gitRoot: string, filePath: string): Promise<Buffer | undefined> {
	try {
		const absolute = path.join(gitRoot, filePath);
		const info = await fs.promises.stat(absolute);
		if (!info.isFile() || info.size > MAX_BYTES) {
			return undefined;
		}
		return await fs.promises.readFile(absolute);
	} catch {
		return undefined;
	}
}
