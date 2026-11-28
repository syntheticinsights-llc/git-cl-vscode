import * as fs from 'fs';
import { parse } from 'jsonc-parser';
import * as path from 'path';

export const DEFAULT_REVIEW_TEMPLATE_FILE = '.vscode/git-cl-review-prompt.md';

/** The extension setting `git-cl.review.templateFile`, as it is keyed in `.vscode/settings.json`. */
export const REVIEW_TEMPLATE_FILE_SETTING = 'git-cl.review.templateFile';

export const DEFAULT_REVIEW_TEMPLATE = `Review the changes in changelist \`{{changelist}}\`.

- List its files with \`git cl status {{changelist}} --all\` and read the changes with \`git cl diff {{changelist}} --both\`.
- Files:
{{files}}
- Report only real bugs users will hit, each with concrete reproduction steps, file:line, consequence and a suggested fix.
- Do not modify code.
`;

export interface ReviewPromptContext {
	changelist: string;
	files: readonly string[];
}

/**
 * The template path set for the extension in the repository's `.vscode/settings.json`, so the CLI follows the
 * same setting without VS Code. User-level settings are invisible here; only the committed workspace file counts.
 */
export function workspaceReviewTemplateFile(gitRoot: string): string {
	let text: string;
	try {
		text = fs.readFileSync(path.join(gitRoot, '.vscode', 'settings.json'), 'utf-8');
	} catch {
		return DEFAULT_REVIEW_TEMPLATE_FILE;
	}
	const configured: unknown = parse(text, [], { allowTrailingComma: true })?.[REVIEW_TEMPLATE_FILE_SETTING];
	return typeof configured === 'string' && configured.length > 0 ? configured : DEFAULT_REVIEW_TEMPLATE_FILE;
}

/** Reads the repository's review template, falling back to the built-in default when it does not exist. */
export function readReviewTemplateFile(gitRoot: string, relativePath = DEFAULT_REVIEW_TEMPLATE_FILE): string {
	try {
		return fs.readFileSync(path.resolve(gitRoot, relativePath), 'utf-8');
	} catch {
		return DEFAULT_REVIEW_TEMPLATE;
	}
}

/** Fills `{{changelist}}` and `{{files}}` (one "  - path" line per file) in the template. */
export function renderReviewPrompt(template: string, context: ReviewPromptContext): string {
	const files = context.files.map(file => `  - ${file}`).join('\n');
	return template
		.replace(/\{\{\s*changelist\s*\}\}/g, () => context.changelist)
		.replace(/\{\{\s*files\s*\}\}/g, () => files);
}
