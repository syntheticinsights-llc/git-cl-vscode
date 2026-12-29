import { importLanguageForFile, splitImportRegion } from './importStatements';

const ORDINARY_MODIFICATION_STATUSES = new Set([' M', 'M ', 'MM']);

/** Eligibility before reading contents: extension, ordinary modification, not a rename. */
export function canBeImportOnly(
	filePath: string,
	status: string | undefined,
	renamed = false
): boolean {
	if (renamed || !importLanguageForFile(filePath)) {
		return false;
	}
	return status !== undefined && ORDINARY_MODIFICATION_STATUSES.has(status);
}

/**
 * True when replacing the top-level import statements is the only non-blank
 * difference between HEAD and the working tree. Failures read as "no".
 */
export function isImportOnlyChange(
	filePath: string,
	oldContent: string | undefined,
	newContent: string | undefined
): boolean {
	const language = importLanguageForFile(filePath);
	if (!language || oldContent === undefined || newContent === undefined) {
		return false;
	}
	const before = splitImportRegion(language, oldContent);
	const after = splitImportRegion(language, newContent);
	if (!before || !after || before.remainder !== after.remainder) {
		return false;
	}
	return !sameStrings(before.imports, after.imports);
}

function sameStrings(before: readonly string[], after: readonly string[]): boolean {
	if (before.length !== after.length) {
		return false;
	}
	for (let index = 0; index < before.length; index++) {
		if (before[index] !== after[index]) {
			return false;
		}
	}
	return true;
}
