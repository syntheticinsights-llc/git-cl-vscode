import { ImportLanguage, ImportScan, scanImportRegion, SourceRange } from './importScanners';

export interface ImportSplit {
	readonly imports: readonly string[];
	readonly remainder: string;
}

/** Languages whose files can fold into Import-only changes. */
export function importLanguageForFile(filePath: string): ImportLanguage | undefined {
	if (filePath.endsWith('.dart')) {
		return 'dart';
	}
	if (filePath.endsWith('.ts') || filePath.endsWith('.tsx')) {
		return 'typescript';
	}
	return undefined;
}

/**
 * Splits a file into its top-level import statements and the remaining content
 * after removing blank lines. Returns undefined when an import shares a line
 * with other code or cannot be scanned.
 */
export function splitImportRegion(language: ImportLanguage, rawText: string): ImportSplit | undefined {
	const text = rawText.replace(/\r\n?/g, '\n');
	if (text.includes('\0')) {
		return undefined;
	}
	const scan = scanImportRegion(language, text);
	const remainder = buildRemainder(text, scan);
	if (remainder === undefined) {
		return undefined;
	}
	return {
		imports: scan.imports.map(range => text.slice(range.start, range.end)),
		remainder,
	};
}

function buildRemainder(text: string, scan: ImportScan): string | undefined {
	const remainder: string[] = [];
	let lineStart = 0;
	while (lineStart <= text.length) {
		const newline = text.indexOf('\n', lineStart);
		const lineEnd = newline === -1 ? text.length : newline;
		const lineImports = scan.imports.filter(range => range.start < lineEnd && range.end > lineStart);
		let line = '';
		for (let offset = lineStart; offset < lineEnd; offset++) {
			const ch = text[offset];
			if (inRanges(offset, lineImports)) {
				continue;
			}
			if (lineImports.length > 0 && !/\s/.test(ch) && ch !== '\uFEFF' && !inRanges(offset, scan.comments)) {
				return undefined;
			}
			line += ch;
		}
		if (line.trim() !== '') {
			remainder.push(line);
		}
		if (newline === -1) {
			break;
		}
		lineStart = newline + 1;
	}
	return remainder.join('\n');
}

function inRanges(offset: number, ranges: readonly SourceRange[]): boolean {
	return ranges.some(range => offset >= range.start && offset < range.end);
}
