/**
 * Picks a codicon and theme color for a changelist from role words in its
 * name. Only whole dash-separated segments match, so `l10n-shared` is
 * localization while a passing mention inside another word is not. Rules run
 * in order and the first hit wins: a changelist called `…-refactor-handoff`
 * carries a document, not a refactoring, so `handoff` is checked first.
 *
 * Colors come from the `charts` palette, which every theme defines for both
 * light and dark. Every row is tinted except Unassigned, which stays neutral so
 * it still reads as the bin for files no changelist owns.
 */

export interface ChangelistIcon {
	readonly codicon: string;
	readonly color?: string;
}

interface IconRule {
	readonly segments: readonly string[];
	readonly icon: ChangelistIcon;
}

const ICON_RULES: readonly IconRule[] = [
	{ segments: ['handoff'], icon: { codicon: 'book', color: 'charts.blue' } },
	{ segments: ['l10n', 'i18n', 'intl', 'locale'], icon: { codicon: 'globe', color: 'charts.green' } },
	{ segments: ['fix', 'bugfix', 'hotfix'], icon: { codicon: 'bug', color: 'charts.red' } },
	{ segments: ['refactor'], icon: { codicon: 'wrench', color: 'charts.orange' } },
	{ segments: ['test', 'tests', 'spec', 'specs'], icon: { codicon: 'beaker', color: 'charts.yellow' } },
	{ segments: ['docs', 'doc', 'readme'], icon: { codicon: 'file-text', color: 'charts.blue' } },
];

/** The list icon used for changelists that carry no role word. */
export const DEFAULT_CHANGELIST_ICON: ChangelistIcon = {
	codicon: 'list-unordered',
	color: 'charts.blue',
};

/** Header of a collapsible prefix group. */
export const PREFIX_GROUP_ICON: ChangelistIcon = {
	codicon: 'layers',
	color: 'charts.purple',
};

/** A changelist whose changes are stashed off disk. */
export const STASHED_CHANGELIST_ICON: ChangelistIcon = {
	codicon: 'eye-closed',
	color: 'charts.purple',
};

export function changelistIcon(name: string): ChangelistIcon {
	const segments = name.toLowerCase().split('-');
	const rule = ICON_RULES.find(candidate =>
		candidate.segments.some(token => segments.includes(token))
	);
	return rule?.icon ?? DEFAULT_CHANGELIST_ICON;
}
