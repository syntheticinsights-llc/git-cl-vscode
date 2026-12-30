// TODO: Isomorphic to mule/panel/src/ui/theme.ts; extract a shared panel UI package once more tools reuse it or it grows.
import { type CSSVariablesResolver, createTheme } from '@mantine/core';

export const gitClTheme = createTheme({
  primaryColor: 'indigo',
  black: '#1f2328',
  white: '#ffffff',
  fontSizes: {
    xs: '13px',
    sm: '14px',
  },
  fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  fontFamilyMonospace: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
  colors: {
    dark: [
      '#e7e9ee',
      '#c4c8d1',
      '#9097a4',
      '#68707e',
      '#3d424d',
      '#313640',
      '#282c34',
      '#1b1e24',
      '#15171c',
      '#121418',
    ],
  },
  components: {
    Button: { defaultProps: { size: 'xs' } },
  },
});

/** Two surface layers: cool gray canvas in light, near-black canvas in dark, with a soft card on top. */
export const gitClCssVariablesResolver: CSSVariablesResolver = () => ({
  variables: {},
  light: {
    '--mantine-color-body': 'var(--mantine-color-gray-1)',
    '--mantine-color-text': '#1f2328',
    '--mantine-color-dimmed': '#57606a',
    '--git-cl-surface': '#ffffff',
    '--git-cl-rail': '#f6f8fa',
    '--git-cl-border': '#d8dee4',
    '--git-cl-tree-line': '#dde2e7',
    '--git-status-modified': '#895503',
    '--git-status-added': '#007100',
    '--git-status-deleted': '#ad0707',
    '--git-status-renamed': '#1971c2',
    '--git-status-conflict': '#ad0707',
  },
  dark: {
    '--mantine-color-body': 'var(--mantine-color-dark-9)',
    '--mantine-color-text': '#e7e9ee',
    '--mantine-color-dimmed': '#9da5b4',
    '--git-cl-surface': 'var(--mantine-color-dark-7)',
    '--git-cl-rail': 'var(--mantine-color-dark-8)',
    '--git-cl-border': 'var(--mantine-color-dark-6)',
    '--git-cl-tree-line': 'rgba(255, 255, 255, 0.10)',
    '--git-status-modified': '#e2c08d',
    '--git-status-added': '#73c991',
    '--git-status-deleted': '#c74e39',
    '--git-status-renamed': '#74c0fc',
    '--git-status-conflict': '#e4676b',
  },
});

const conflictedCodes = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU']);

type StatusCategory = 'conflict' | 'modified' | 'deleted' | 'renamed' | 'added';

function classifyStatus(code: string | undefined): StatusCategory | null {
  if (!code) return null;
  if (conflictedCodes.has(code)) return 'conflict';
  const letters = code.replaceAll(' ', '');
  if (letters.length === 0) return null;
  if (letters === '!') return 'conflict';
  if (letters === '??' || letters === '?' || letters === 'U') return 'added';
  if (letters.includes('D')) return 'deleted';
  if (letters.includes('A')) return 'added';
  if (letters.includes('R') || letters.includes('C')) return 'renamed';
  if (letters.includes('M') || letters.includes('T')) return 'modified';
  return null;
}

const categoryInk: Record<StatusCategory, string> = {
  conflict: 'var(--git-status-conflict)',
  modified: 'var(--git-status-modified)',
  deleted: 'var(--git-status-deleted)',
  renamed: 'var(--git-status-renamed)',
  added: 'var(--git-status-added)',
};

/** VS Code-aligned semantic ink for Git status letters, filenames, and propagated folders. */
export function statusInk(code: string | undefined): string {
  const category = classifyStatus(code);
  return category ? categoryInk[category] : 'var(--mantine-color-dimmed)';
}

/** Optional text color for filenames and folders; undefined keeps default neutral text. */
export function statusTextColor(code: string | undefined): string | undefined {
  const category = classifyStatus(code);
  return category ? categoryInk[category] : undefined;
}

const folderPriority: Record<StatusCategory, number> = {
  conflict: 5,
  modified: 4,
  deleted: 3,
  renamed: 2,
  added: 1,
};

const categoryCode: Record<StatusCategory, string> = {
  conflict: 'UU',
  modified: 'M',
  deleted: 'D',
  renamed: 'R',
  added: 'A',
};

/** Bubbles descendant file statuses onto parent folders following VS Code's precedence. */
export function aggregateFolderStatus(codes: Iterable<string | undefined>): string | undefined {
  let best: StatusCategory | null = null;
  let bestRank = 0;
  for (const code of codes) {
    const category = classifyStatus(code);
    if (!category) continue;
    const rank = folderPriority[category];
    if (rank > bestRank) {
      best = category;
      bestRank = rank;
      if (bestRank === 5) break;
    }
  }
  return best ? categoryCode[best] : undefined;
}
