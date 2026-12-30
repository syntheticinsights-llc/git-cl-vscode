import { describe, expect, it } from 'vitest';
import {
	defaultPaneWidths,
	dragPaneWidth,
	parsePaneWidthPreference,
	PANE_MIN_WIDTHS,
	PANE_SPLITTER_WIDTH,
	resolvePaneLayout,
} from '../../panel/src/ui/paneLayout';

const splitters = PANE_SPLITTER_WIDTH * 2;

describe('defaultPaneWidths', () => {
	it('matches the clamped percentage defaults', () => {
		const mid = defaultPaneWidths(1200);
		expect(mid.leftWidth).toBeCloseTo(240);
		expect(mid.rightWidth).toBeCloseTo(336);
		expect(defaultPaneWidths(2000)).toEqual({ leftWidth: 270, rightWidth: 390 });
		expect(defaultPaneWidths(960)).toEqual({ leftWidth: 210, rightWidth: 280 });
	});
});

describe('resolvePaneLayout', () => {
	it('derives defaults and leaves room for the splitters in the center pane', () => {
		const layout = resolvePaneLayout(1200, {});
		expect(layout.leftWidth).toBeCloseTo(240);
		expect(layout.rightWidth).toBeCloseTo(336);
		expect(layout.centerWidth).toBeCloseTo(1200 - splitters - 240 - 336);
	});

	it('honors stored ratios', () => {
		const layout = resolvePaneLayout(1000, { leftRatio: 0.3, rightRatio: 0.25 });
		expect(layout.leftWidth).toBeCloseTo(300);
		expect(layout.rightWidth).toBeCloseTo(250);
		expect(layout.centerWidth).toBeCloseTo(1000 - splitters - 550);
	});

	it('scales both sides proportionally when the window narrows below the stored widths', () => {
		const layout = resolvePaneLayout(900, { leftRatio: 0.5, rightRatio: 0.5 });
		expect(layout.centerWidth).toBeCloseTo(PANE_MIN_WIDTHS.center);
		expect(layout.leftWidth).toBeGreaterThanOrEqual(PANE_MIN_WIDTHS.left);
		expect(layout.rightWidth).toBeGreaterThanOrEqual(PANE_MIN_WIDTHS.right);
		expect(layout.leftWidth + layout.rightWidth + layout.centerWidth + splitters).toBeCloseTo(900);
	});

	it('ignores invalid stored ratios', () => {
		const expected = resolvePaneLayout(1200, {});
		expect(resolvePaneLayout(1200, { leftRatio: 0, rightRatio: 1 })).toEqual(expected);
		expect(resolvePaneLayout(1200, { leftRatio: Number.NaN, rightRatio: -0.2 })).toEqual(expected);
	});
});

describe('dragPaneWidth', () => {
	it('clamps the left pane so the center keeps its minimum width', () => {
		const layout = resolvePaneLayout(1000, { leftRatio: 0.24, rightRatio: 0.336 });
		const maxLeft = 1000 - splitters - layout.rightWidth - PANE_MIN_WIDTHS.center;
		expect(dragPaneWidth(1000, layout, 'left', 500)).toBeCloseTo(maxLeft);
		expect(dragPaneWidth(1000, layout, 'left', 40)).toBe(PANE_MIN_WIDTHS.left);
		expect(dragPaneWidth(1000, layout, 'left', 300)).toBe(300);
	});

	it('clamps the right pane so the center keeps its minimum width', () => {
		const layout = resolvePaneLayout(1000, { leftRatio: 0.24, rightRatio: 0.336 });
		const maxRight = 1000 - splitters - layout.leftWidth - PANE_MIN_WIDTHS.center;
		expect(dragPaneWidth(1000, layout, 'right', 900)).toBeCloseTo(maxRight);
		expect(dragPaneWidth(1000, layout, 'right', 100)).toBe(PANE_MIN_WIDTHS.right);
		expect(dragPaneWidth(1000, layout, 'right', 400)).toBe(400);
	});
});

describe('parsePaneWidthPreference', () => {
	it('keeps only finite ratios strictly between 0 and 1', () => {
		expect(parsePaneWidthPreference({ leftRatio: 0.25, rightRatio: 0.3 })).toEqual({
			leftRatio: 0.25,
			rightRatio: 0.3,
		});
		expect(parsePaneWidthPreference({ leftRatio: 2, rightRatio: 'x' })).toEqual({});
		expect(parsePaneWidthPreference(null)).toEqual({});
		expect(parsePaneWidthPreference([0.2])).toEqual({});
	});
});
