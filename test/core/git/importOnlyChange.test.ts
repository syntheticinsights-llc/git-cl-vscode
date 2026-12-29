import { describe, expect, it } from 'vitest';
import { canBeImportOnly, isImportOnlyChange } from '../../../src/core/git/importOnlyChange';

function dartChange(oldContent: string, newContent: string): boolean {
	return isImportOnlyChange('lib/feature.dart', oldContent, newContent);
}

function tsChange(oldContent: string, newContent: string, filePath = 'src/feature.ts'): boolean {
	return isImportOnlyChange(filePath, oldContent, newContent);
}

describe('import-only eligibility', () => {
	it('accepts Dart, TypeScript, and TSX files only', () => {
		expect(canBeImportOnly('src/a.ts', ' M')).toBe(true);
		expect(canBeImportOnly('src/a.tsx', ' M')).toBe(true);
		expect(canBeImportOnly('lib/a.dart', ' M')).toBe(true);
		expect(canBeImportOnly('src/a.js', ' M')).toBe(false);
		expect(canBeImportOnly('src/a.jsx', ' M')).toBe(false);
		expect(canBeImportOnly('src/a.dart.tsx.bak', ' M')).toBe(false);
	});

	it('accepts ordinary modifications with both HEAD and worktree content', () => {
		for (const status of [' M', 'M ', 'MM']) {
			expect(canBeImportOnly('lib/feature.dart', status)).toBe(true);
		}
	});

	it('rejects additions, untracked, deletions, conflicts, renames, and type changes', () => {
		for (const status of ['A ', '??', ' D', 'D ', 'R ', 'C ', 'UU', 'AA', 'T ', 'AM', 'MD', undefined]) {
			expect(canBeImportOnly('lib/feature.dart', status)).toBe(false);
		}
		expect(canBeImportOnly('lib/feature.dart', ' M', true)).toBe(false);
	});

	it('rejects unreadable, missing, or binary content', () => {
		expect(isImportOnlyChange('lib/feature.dart', undefined, "import 'b.dart';\n")).toBe(false);
		expect(isImportOnlyChange('lib/feature.dart', "import 'a.dart';\n", undefined)).toBe(false);
		expect(dartChange("import 'a.dart';\n\0", "import 'b.dart';\n\0")).toBe(false);
	});

	it('normalizes CRLF and CR line endings before comparing', () => {
		expect(dartChange("import 'a.dart';\r\nclass A {}\r\n", "import 'b.dart';\r\nclass A {}\r\n")).toBe(true);
		expect(dartChange("import 'a.dart';\nclass A {}\n", "import 'a.dart';\r\nclass A {}\r\n")).toBe(false);
	});
});

describe('isImportOnlyChange grouping by remainder', () => {
	it('accepts changed, added, removed, and reordered imports when the rest is unchanged', () => {
		const body = 'class A { void run() {} }\n';
		expect(dartChange(`import 'a.dart';\n${body}`, `import 'b.dart';\n${body}`)).toBe(true);
		expect(dartChange(`${body}`, `import 'a.dart';\n${body}`)).toBe(true);
		expect(dartChange(`import 'a.dart';\n${body}`, body)).toBe(true);
		expect(dartChange(`import 'a.dart';\nimport 'b.dart';\n${body}`, `import 'b.dart';\nimport 'a.dart';\n${body}`)).toBe(true);
	});

	it('rejects unchanged files, blank-line-only edits, and other code changes', () => {
		const withImport = "import 'a.dart';\n\nclass A {}\n";
		expect(dartChange(withImport, withImport)).toBe(false);
		expect(dartChange(withImport, "import 'a.dart';\nclass A {}\n")).toBe(false);
		expect(dartChange(withImport, "import 'b.dart';\nclass A { int x = 1; }\n")).toBe(false);
		expect(dartChange(withImport, "import 'b.dart';\n\nclass A {}\n")).toBe(true);
	});

	it('ignores blank lines in remaining content but not comment changes', () => {
		expect(dartChange(
			"import 'a.dart';\n// keep\n\nclass A {}\n",
			"import 'b.dart';\n\n// keep\nclass A {}\n"
		)).toBe(true);
		expect(dartChange(
			"import 'a.dart';\n// keep\nclass A {}\n",
			"import 'b.dart';\n// changed\nclass A {}\n"
		)).toBe(false);
	});
});

describe('Dart import scanning', () => {
	it('handles multi-line imports with conditional URIs and show/hide', () => {
		const before = [
			"import 'package:a/a.dart'",
			"    if (dart.library.io) 'package:a/io.dart'",
			'    deferred as a',
			'    show A, B',
			'    hide C;',
			'class Feature {}',
			'',
		].join('\n');
		const after = before.replace("'package:a/io.dart'", "'package:a/io_v2.dart'");
		expect(dartChange(before, after)).toBe(true);
		expect(dartChange(before, before.replace('show A, B', 'show A, C'))).toBe(true);
		expect(dartChange(before, before.replace('class Feature {}', 'class Feature { int x = 1; }'))).toBe(false);
	});

	it('keeps library, part, export, and comments in remaining content while continuing to scan', () => {
		const base = [
			'library feature;',
			'// import fake;',
			"import 'package:a/a.dart' show A;",
			"export 'package:a/reexport.dart';",
			"part 'feature.g.dart';",
			"import 'package:a/b.dart' as b;",
			'/* block comment with import fake2; */',
			'class Feature {}',
			'',
		].join('\n');
		expect(dartChange(base, base.replace("package:a/b.dart", 'package:a/b_v2.dart'))).toBe(true);
		expect(dartChange(base, base.replace("export 'package:a/reexport.dart';", "export 'package:a/reexport_v2.dart';"))).toBe(false);
		expect(dartChange(base, base.replace("part 'feature.g.dart';", "part 'feature_v2.g.dart';"))).toBe(false);
		expect(dartChange(base, base.replace('library feature;', 'library feature_v2;'))).toBe(false);
		expect(dartChange(base, base.replace('// import fake;', '// import changed;'))).toBe(false);
	});

	it('keeps trailing comments on import lines in remaining content', () => {
		expect(dartChange(
			"import 'package:a/a.dart'; // keep\nclass A {}\n",
			"import 'package:a/b.dart'; // keep\nclass A {}\n"
		)).toBe(true);
		expect(dartChange(
			"import 'package:a/a.dart'; // keep\nclass A {}\n",
			"import 'package:a/b.dart'; // changed\nclass A {}\n"
		)).toBe(false);
	});

	it('does not treat import-like text in comments or strings as imports', () => {
		const lit = "final fake = \"import 'package:fake/fake.dart';\";\n";
		const before = `// import 'package:fake/a.dart';\nclass A {}\n${lit}`;
		const after = `// import 'package:fake/a.dart';\nclass A {}\n${lit}`;
		expect(dartChange(before, after)).toBe(false);
		expect(dartChange(before, after.replace('package:fake/fake.dart', 'package:fake/other.dart'))).toBe(false);
		const withReal = `import 'package:a/a.dart';\nclass A {}\n${lit}`;
		expect(dartChange(withReal, withReal.replace('package:a/a.dart', 'package:a/b.dart'))).toBe(true);
	});

	it('rejects an import sharing a line with other code', () => {
		expect(dartChange(
			"import 'package:a/a.dart'; final value = 1;\nclass A {}\n",
			"import 'package:a/b.dart'; final value = 1;\nclass A {}\n"
		)).toBe(false);
		expect(dartChange(
			"import 'package:a/a.dart'; import 'package:a/other.dart';\nclass A {}\n",
			"import 'package:a/b.dart'; import 'package:a/other.dart';\nclass A {}\n"
		)).toBe(true);
	});

	it('rejects unsupported or unparseable directives', () => {
		expect(dartChange("import r'package:a/raw.dart';\nclass A {}\n", "import r'package:a/raw2.dart';\nclass A {}\n")).toBe(false);
		expect(dartChange("import '''package:a/triple.dart''';\nclass A {}\n", "import '''package:a/triple2.dart''';\nclass A {}\n")).toBe(false);
		expect(dartChange("import /* comment */ 'package:a/a.dart';\nclass A {}\n", "import /* comment */ 'package:a/b.dart';\nclass A {}\n")).toBe(false);
		expect(dartChange("import 'package:a/a.dart'\nclass A {}\n", "import 'package:a/b.dart'\nclass A {}\n")).toBe(false);
	});
});

describe('TypeScript import scanning', () => {
	it('handles multi-line imports, comments, type-only imports, and omitted semicolons', () => {
		const before = [
			"'use client';",
			'// import fake from \'package:fake\';',
			'/* block comment with import x from \'x\'; */',
			'import {',
			'  type Alpha,',
			'  beta as gamma,',
			'} from \'pkg/a\';',
			"import type DefaultType from 'pkg/type';",
			"import type * as Types from 'pkg/types';",
			"import data from 'pkg/data.json' with { type: 'json' };",
			'const value = 1;',
			'',
		].join('\n');
		expect(tsChange(before, before.replace("pkg/a", 'pkg/a2'))).toBe(true);
		expect(tsChange(before, before.replace('pkg/type', 'pkg/type2'))).toBe(true);
		expect(tsChange(before, before.replace('pkg/types', 'pkg/types2'))).toBe(true);
		expect(tsChange(before, before.replace('pkg/data.json', 'pkg/data2.json'))).toBe(true);
		expect(tsChange(before, before.replace("'use client'", "'use server'"))).toBe(false);
		expect(tsChange(before, before.replace('const value = 1;', 'const value = 2;'))).toBe(false);
	});

	it('accepts omitted semicolons and multiline syntax', () => {
		const before = [
			'import {',
			'  alpha,',
			'  beta',
			"} from 'pkg/a'",
			'const value = alpha + beta;',
		].join('\n') + '\n';
		expect(tsChange(before, before.replace("'pkg/a'", "'pkg/b'"))).toBe(true);
		expect(tsChange(before, before.replace('alpha + beta', 'alpha - beta'))).toBe(false);
	});

	it('rejects side-effect imports and empty-binding imports', () => {
		expect(tsChange("import './side-effect';\nconst x = 1;\n", "import './other-side-effect';\nconst x = 1;\n")).toBe(false);
		expect(tsChange("import {} from 'pkg/a';\nconst x = 1;\n", "import {} from 'pkg/b';\nconst x = 1;\n")).toBe(false);
		const before = "import './side-effect';\nimport value from 'pkg/a';\nconst x = 1;\n";
		expect(tsChange(before, before.replace("'pkg/a'", "'pkg/b'"))).toBe(true);
	});

	it('keeps export-from statements in remaining content and keeps scanning past them', () => {
		const before = [
			"export * from 'pkg/star';",
			"export { alpha } from 'pkg/named';",
			"export type { Beta } from 'pkg/type';",
			"import value from 'pkg/value';",
			'const x = value;',
			'',
		].join('\n');
		expect(tsChange(before, before.replace("'pkg/star'", "'pkg/star2'"))).toBe(false);
		expect(tsChange(before, before.replace("'pkg/named'", "'pkg/named2'"))).toBe(false);
		expect(tsChange(before, before.replace("'pkg/type'", "'pkg/type2'"))).toBe(false);
		expect(tsChange(before, before.replace("'pkg/value'", "'pkg/value2'"))).toBe(true);
		const withExportDeclaration = "import value from 'pkg/value';\nexport const x = value;\n";
		expect(tsChange(withExportDeclaration, withExportDeclaration.replace("'pkg/value'", "'pkg/value2'"))).toBe(true);
		expect(tsChange(withExportDeclaration, withExportDeclaration.replace('export const x = value;', 'export const x = 2;'))).toBe(false);
	});

	it('stops at body content and treats later imports as remaining content', () => {
		const before = "const x = 1;\nimport value from 'pkg/late';\n";
		expect(tsChange(before, before.replace("'pkg/late'", "'pkg/late2'"))).toBe(false);
		const withEarlyAndLate = "import early from 'pkg/early';\nconst x = 1;\nimport late from 'pkg/late';\n";
		expect(tsChange(withEarlyAndLate, withEarlyAndLate.replace("'pkg/late'", "'pkg/late2'"))).toBe(false);
	});

	it('does not scan strings, templates, comments, or JSX for imports', () => {
		const body = [
			"const fake = \"import fake from 'pkg/fake';\";",
			'const template = `import fake from \'pkg/template\';`;',
			'const view = <div>import fake from \'pkg/jsx\';</div>;',
			'',
		].join('\n');
		const before = `import value from 'pkg/value';\n${body}`;
		expect(tsChange(before, before.replace("'pkg/value'", "'pkg/value2'"), 'src/view.tsx')).toBe(true);
		expect(tsChange(before, before.replace('pkg/jsx', 'pkg/jsx2'), 'src/view.tsx')).toBe(false);
		expect(tsChange(before, before.replace('pkg/fake', 'pkg/fake2'))).toBe(false);
	});

	it('rejects imports sharing a line with other statements or a directive', () => {
		expect(tsChange(
			"import value from 'pkg/a'; const x = value;\n",
			"import value from 'pkg/b'; const x = value;\n"
		)).toBe(false);
		expect(tsChange(
			"'use client'; import value from 'pkg/a';\nconst x = value;\n",
			"'use client'; import value from 'pkg/b';\nconst x = value;\n"
		)).toBe(false);
		expect(tsChange(
			"import a from 'pkg/a'; import b from 'pkg/b';\nconst x = a + b;\n",
			"import a from 'pkg/a2'; import b from 'pkg/b';\nconst x = a + b;\n"
		)).toBe(true);
	});

	it('rejects unsupported or unparseable directives', () => {
		const dynamic = "import('pkg/a').then(load);\n";
		expect(tsChange(dynamic, dynamic.replace('pkg/a', 'pkg/b'))).toBe(false);
		expect(tsChange("import { from 'pkg/a';\n", "import { from 'pkg/b';\n")).toBe(false);
		expect(tsChange("import alias = require('pkg/a');\nconst x = alias;\n", "import alias = require('pkg/b');\nconst x = alias;\n")).toBe(false);
		expect(tsChange("import a from 'pkg/a';\nimport {\n  // note\n  b\n} from 'pkg/b';\n", "import a from 'pkg/a';\nimport {\n  // note\n  b\n} from 'pkg/c';\n")).toBe(false);
	});

	it('handles default binding named type', () => {
		const before = "import type from 'pkg/type';\nconst x = type;\n";
		expect(tsChange(before, before.replace("'pkg/type'", "'pkg/other'"))).toBe(true);
	});
});
