import * as vscode from 'vscode';

export interface BuiltinGitRepository {
	status(): Promise<void>;
}

interface BuiltinGitApi {
	getRepository(uri: vscode.Uri): BuiltinGitRepository | null;
}

interface BuiltinGitExtension {
	getAPI(version: 1): BuiltinGitApi;
}

/**
 * Resolves the builtin Git extension's repository for [gitRoot]; undefined when
 * the extension is disabled or has not opened the repository.
 *
 * Calling [BuiltinGitRepository.status] after panel writes makes the Source
 * Control view notice index/HEAD changes made by our CLI immediately instead
 * of waiting for the builtin extension's own debounced refresh.
 */
export async function getBuiltinGitRepository(gitRoot: string): Promise<BuiltinGitRepository | undefined> {
	try {
		const extension = vscode.extensions.getExtension<BuiltinGitExtension>('vscode.git');
		if (!extension) {
			return undefined;
		}
		const exports = extension.isActive ? extension.exports : await extension.activate();
		return exports.getAPI(1).getRepository(vscode.Uri.file(gitRoot)) ?? undefined;
	} catch {
		return undefined;
	}
}
