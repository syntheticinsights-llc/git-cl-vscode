import { describe, expect, it } from 'vitest';
import {
	buildCommitDocument,
	extractCommitMessage,
	findCommitCommentStart,
	STAGED_FILES_MARKER,
	validateCommitDocument,
} from '../../../src/core/staging/commitDocument';

describe('commitDocument', () => {
	it('builds a document whose validated message round-trips', () => {
		const document = buildCommitDocument('fix: handle empty files\n\nKeeps # comments in the body', [
			'src/a.ts',
			'old name -> new name',
		]);

		expect(document).toContain('#   src/a.ts');
		expect(document).toContain('#   old name -> new name');
		expect(validateCommitDocument(document, ['src/a.ts', 'old name -> new name'])).toEqual({
			valid: true,
			message: 'fix: handle empty files\n\nKeeps # comments in the body',
		});
		expect(extractCommitMessage(document)).toBe('fix: handle empty files\n\nKeeps # comments in the body');
	});

	it('lists (none) when there are no staged files', () => {
		const document = buildCommitDocument('', []);

		expect(document).toContain('#   (none)');
		expect(validateCommitDocument(document, [])).toEqual({ valid: true, message: '' });
	});

	it('allows CRLF line endings and trailing newlines added on save', () => {
		const document = buildCommitDocument('message body', ['a.ts']);

		expect(validateCommitDocument(`${document.replace(/\n/g, '\r\n')}\r\n\r\n`, ['a.ts'])).toEqual({
			valid: true,
			message: 'message body',
		});
	});

	it('rejects a missing, altered, or mismatched comment block', () => {
		const document = buildCommitDocument('message', ['a.ts']);
		const start = findCommitCommentStart(document);

		expect(validateCommitDocument('message without marker', ['a.ts']).valid).toBe(false);
		expect(validateCommitDocument(`${document}extra`, ['a.ts']).valid).toBe(false);
		expect(validateCommitDocument(document, ['a.ts', 'b.ts']).valid).toBe(false);
		expect(validateCommitDocument(document.slice(0, start) + '#   b.ts', ['a.ts']).valid).toBe(false);
	});

	it('extracts the message before the last marker so a marker line in the message survives', () => {
		const text = `subject\n${STAGED_FILES_MARKER}\nbody\n\n${STAGED_FILES_MARKER}\n# Files to be committed:\n`;

		expect(findCommitCommentStart(text)).toBe(text.lastIndexOf(STAGED_FILES_MARKER));
		expect(extractCommitMessage(text)).toBe(`subject\n${STAGED_FILES_MARKER}\nbody`);
	});

	it('escapes line breaks in staged file names inside comments', () => {
		const document = buildCommitDocument('message', ['weird\r\nname.ts']);

		expect(document).toContain('#   weird\\r\\nname.ts');
		expect(validateCommitDocument(document, ['weird\r\nname.ts']).valid).toBe(true);
	});
});
