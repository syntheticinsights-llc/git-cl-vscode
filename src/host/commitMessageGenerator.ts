import * as vscode from 'vscode';

const INSTRUCTIONS = [
	'Generate a Git commit message for the staged diff below.',
	'Write in English, imperative mood: one concise subject line under 72 characters,',
	'optionally followed by a blank line and a short body explaining what and why.',
	'Only describe changes present in the diff. Return only the commit message text,',
	'without markdown fences, quotes, or commentary.',
].join(' ');

/**
 * Asks a Copilot language model through the public Language Model API using only
 * the staged diff. Unlike github.copilot.git.generateCommitMessage, this never
 * reads or writes any repository's Source Control input box.
 */
export async function generateStagedCommitMessage(
	stagedDiff: string,
	token?: vscode.CancellationToken
): Promise<string> {
	const models = await vscode.lm.selectChatModels({ vendor: 'copilot' });
	const model = models[0];
	if (!model) {
		throw new Error('No Copilot language model is available in this VS Code window.');
	}
	const prompt = `${INSTRUCTIONS}\n\nStaged diff:\n${stagedDiff}`;
	const response = await model.sendRequest(
		[vscode.LanguageModelChatMessage.User(prompt)],
		{},
		token
	);
	let text = '';
	for await (const chunk of response.text) {
		text += chunk;
	}
	const cleaned = cleanGeneratedMessage(text);
	if (!cleaned) {
		throw new Error('Copilot returned an empty commit message.');
	}
	return cleaned;
}

export function describeGenerationError(error: unknown): string {
	if (error instanceof vscode.LanguageModelError) {
		switch (error.code) {
			case vscode.LanguageModelError.NoPermissions.name:
				return 'Copilot access was not granted.';
			case vscode.LanguageModelError.Blocked.name:
				return 'Copilot is blocked or its quota was exceeded.';
			case vscode.LanguageModelError.NotFound.name:
				return 'The selected Copilot model is no longer available.';
			default:
				return error.message;
		}
	}
	if (error instanceof Error) {
		return error.message;
	}
	return String(error);
}

function cleanGeneratedMessage(text: string): string {
	let message = text.trim();
	const fenced = message.match(/^```[^\n]*\n([\s\S]*?)\n```$/);
	if (fenced) {
		message = fenced[1].trim();
	}
	return message;
}
