import { describe, expect, it } from 'vitest';
import {
	ARCHIVED_SECTION_ICON,
	archiveSyncIcon,
	changelistIcon,
	DEFAULT_CHANGELIST_ICON,
	PREFIX_GROUP_ICON,
} from '../../../src/extension/changelists/changelistIcons';

describe('changelistIcon', () => {
	it('marks a handoff changelist as a blue document', () => {
		expect(changelistIcon('title-flight-handoff')).toEqual({
			codicon: 'book',
			color: 'charts.blue',
		});
	});

	it('lets handoff outrank other role words in the same name', () => {
		expect(changelistIcon('main-navigation-refactor-handoff')).toEqual({
			codicon: 'book',
			color: 'charts.blue',
		});
	});

	it('marks localization changelists with a green globe', () => {
		expect(changelistIcon('l10n-shared')).toEqual({ codicon: 'globe', color: 'charts.green' });
		expect(changelistIcon('l10n')).toEqual({ codicon: 'globe', color: 'charts.green' });
		expect(changelistIcon('i18n-voice')).toEqual({ codicon: 'globe', color: 'charts.green' });
	});

	it('matches whole segments only', () => {
		expect(changelistIcon('l10nfoo-bar')).toBe(DEFAULT_CHANGELIST_ICON);
		expect(changelistIcon('my-testing')).toBe(DEFAULT_CHANGELIST_ICON);
	});

	it('ignores case', () => {
		expect(changelistIcon('L10N-Shared')).toEqual({ codicon: 'globe', color: 'charts.green' });
		expect(changelistIcon('Task-Handoff')).toEqual({ codicon: 'book', color: 'charts.blue' });
	});

	it('gives fixes, refactors, tests, and docs their own colors', () => {
		expect(changelistIcon('filter-hotfix')).toEqual({ codicon: 'bug', color: 'charts.red' });
		expect(changelistIcon('sync-refactor-1-model')).toEqual({
			codicon: 'wrench',
			color: 'charts.orange',
		});
		expect(changelistIcon('store-specs')).toEqual({ codicon: 'beaker', color: 'charts.yellow' });
		expect(changelistIcon('agents-md-docs')).toEqual({
			codicon: 'file-text',
			color: 'charts.blue',
		});
	});

	it('falls back to the blue list icon', () => {
		expect(changelistIcon('filter-title-flight-1-label-api')).toEqual({
			codicon: 'list-unordered',
			color: 'charts.blue',
		});
		expect(changelistIcon('main-navigation-2-editor-split')).toBe(DEFAULT_CHANGELIST_ICON);
	});
});

describe('view chrome icons', () => {
	it('tints group headers and the Archived section', () => {
		expect(PREFIX_GROUP_ICON).toEqual({ codicon: 'layers', color: 'charts.purple' });
		expect(ARCHIVED_SECTION_ICON).toEqual({ codicon: 'archive', color: 'charts.purple' });
	});

	it('distinguishes every archive sync state', () => {
		expect(archiveSyncIcon('local').codicon).toBe('cloud-upload');
		expect(archiveSyncIcon('synced').codicon).toBe('cloud');
		expect(archiveSyncIcon('remote').codicon).toBe('cloud-download');
		expect(archiveSyncIcon('diverged').codicon).toBe('warning');
	});
});
