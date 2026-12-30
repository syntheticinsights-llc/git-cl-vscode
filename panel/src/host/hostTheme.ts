export type HostColorScheme = 'light' | 'dark';

/** VS Code marks the Webview body with its active theme class instead of relying on prefers-color-scheme. */
export function readHostColorScheme(): HostColorScheme {
  const classes = document.body?.classList;
  if (!classes) return 'light';
  return classes.contains('vscode-dark') || classes.contains('vscode-high-contrast') ? 'dark' : 'light';
}

export function observeHostColorScheme(onChange: (scheme: HostColorScheme) => void): () => void {
  let current = readHostColorScheme();
  const observer = new MutationObserver(() => {
    const next = readHostColorScheme();
    if (next === current) return;
    current = next;
    onChange(next);
  });
  observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });
  return () => observer.disconnect();
}
