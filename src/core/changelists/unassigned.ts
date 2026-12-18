/** Files git reports as changed that no active changelist claims. */
export function unassignedFiles(
	paths: Iterable<string>,
	assigned: ReadonlySet<string>
): string[] {
	const files: string[] = [];
	for (const filePath of paths) {
		if (!assigned.has(filePath)) {
			files.push(filePath);
		}
	}
	return files;
}
