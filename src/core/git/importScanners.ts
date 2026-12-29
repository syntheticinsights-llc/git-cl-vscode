/**
 * Finds import statements at the top of a Dart or TypeScript file with sticky
 * regular expressions. Anything ambiguous stops the scan and stays in the
 * remaining content, so it never folds into Import-only changes by accident.
 */

export type ImportLanguage = 'dart' | 'typescript';

export interface SourceRange {
	readonly start: number;
	readonly end: number;
}

export interface ImportScan {
	readonly imports: readonly SourceRange[];
	readonly comments: readonly SourceRange[];
}

const IDENT = String.raw`[A-Za-z_$][\w$]*`;
const STRING = String.raw`(?:'(?:[^'\\\r\n]|\\.)*'|"(?:[^"\\\r\n]|\\.)*")`;
const DART_CONDITION = String.raw`\s+if\s*\(\s*${IDENT}(?:\.${IDENT})*\s*(?:==\s*(?:'[^'\r\n]*'|"[^"\r\n]*")\s*)?\)\s*${STRING}`;
const DART_LIST = String.raw`\s+(?:show|hide)\s+${IDENT}(?:\s*,\s*${IDENT})*`;
const DART_IMPORT = new RegExp(
	String.raw`import\s+${STRING}(?:${DART_CONDITION})*(?:\s+deferred)?(?:\s+as\s+${IDENT})?(?:${DART_LIST})*\s*;`,
	'y'
);
const DART_DIRECTIVE = new RegExp(
	String.raw`(?:library|part|export)\b(?:[^;'"]|${STRING})*;`,
	'y'
);
const TS_NAMESPACE = String.raw`\*\s*as\s+${IDENT}`;
const TS_NAMED = String.raw`\{(?![^{}]*(?:\/\/|\/\*))(?=[^{}]*[^\s{}])[^{}]*\}`;
const TS_CLAUSE = String.raw`(?:${TS_NAMESPACE}|${TS_NAMED}|${IDENT}(?:\s*,\s*(?:${TS_NAMESPACE}|${TS_NAMED}))?)`;
const TS_ATTRIBUTES = String.raw`(?:\s+(?:with|assert)\s*\{[^{}]*\})?`;
const TS_IMPORT = new RegExp(
	String.raw`import\s+(?:type\s+)?${TS_CLAUSE}\s+from\s+${STRING}${TS_ATTRIBUTES}[ \t]*;?`,
	'y'
);
const TS_OTHER_DIRECTIVE = new RegExp(
	String.raw`(?:import\s+${STRING}${TS_ATTRIBUTES}[ \t]*;?|import\s*\{\s*\}\s*from\s+${STRING}${TS_ATTRIBUTES}[ \t]*;?|export\s+(?:type\s+)?(?:\*(?:\s+as\s+${IDENT})?\s+from|\{[^{}]*\}\s*from)\s+${STRING}${TS_ATTRIBUTES}[ \t]*;?)`,
	'y'
);
const TS_DIRECTIVE = /(?:'(?:[^'\\\r\n]|\\.)*'|"(?:[^"\\\r\n]|\\.)*")[ \t]*;?(?=[ \t]*(?:\r?\n|$))/y;

const WHITESPACE = /\s+/y;
const LINE_COMMENT = /\/\/[^\n\r]*/y;
const BLOCK_COMMENT = /\/\*[\s\S]*?\*\//y;

export function scanImportRegion(language: ImportLanguage, text: string): ImportScan {
	const imports: SourceRange[] = [];
	const comments: SourceRange[] = [];
	const importPattern = language === 'dart' ? DART_IMPORT : TS_IMPORT;
	const otherPatterns = language === 'dart' ? [DART_DIRECTIVE] : [TS_OTHER_DIRECTIVE, TS_DIRECTIVE];
	let pos = 0;
	while (pos < text.length) {
		const trivia = matchTrivia(text, pos);
		if (trivia) {
			if (trivia.comment) {
				comments.push({ start: pos, end: pos + trivia.length });
			}
			pos += trivia.length;
			continue;
		}
		const imported = matchPattern(importPattern, text, pos);
		if (imported !== undefined) {
			imports.push({ start: pos, end: pos + imported });
			pos += imported;
			continue;
		}
		const directive = otherPatterns
			.map(pattern => matchPattern(pattern, text, pos))
			.find(match => match !== undefined);
		if (directive === undefined) {
			break;
		}
		pos += directive;
	}
	return { imports, comments };
}

function matchTrivia(text: string, pos: number): { length: number; comment: boolean } | undefined {
	const whitespace = matchPattern(WHITESPACE, text, pos);
	if (whitespace !== undefined) {
		return { length: whitespace, comment: false };
	}
	const lineComment = matchPattern(LINE_COMMENT, text, pos);
	if (lineComment !== undefined) {
		return { length: lineComment, comment: true };
	}
	const blockComment = matchPattern(BLOCK_COMMENT, text, pos);
	if (blockComment !== undefined) {
		return { length: blockComment, comment: true };
	}
	return undefined;
}

function matchPattern(pattern: RegExp, text: string, pos: number): number | undefined {
	pattern.lastIndex = pos;
	const match = pattern.exec(text);
	return match ? match[0].length : undefined;
}
