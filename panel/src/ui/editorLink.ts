// TODO: Track alongside steward/mule panel primitives and extract a shared panel UI package once more tools reuse editor deep links.
/**
 * Builds the editor deep link from `editorUrlTemplate`. Path segments are encoded individually so
 * `/` separators survive while spaces, `#`, `?` and non-ASCII names stay safe inside the URL.
 * A template that already ends in `/` before `{path}` gets the absolute path joined without a
 * doubled slash, matching `vscode://vscode-remote/ssh-remote+host/Users/...:1`.
 */
export function buildEditorUrl(template: string, repoRoot: string, relativePath: string, line = 1): string {
  const root = repoRoot.replace(/\/+$/, '');
  const relative = relativePath.replace(/^\/+/, '');
  const encodedPath = `${root}/${relative}`
    .split('/')
    .map(segment => encodeURIComponent(segment))
    .join('/');
  let result = '';
  let cursor = 0;
  for (const match of template.matchAll(/\{path\}|\{line\}/g)) {
    const index = match.index ?? 0;
    result += template.slice(cursor, index);
    if (match[0] === '{path}') {
      const joined = index > 0 && template[index - 1] === '/' && encodedPath.startsWith('/');
      result += joined ? encodedPath.slice(1) : encodedPath;
    } else {
      result += String(line);
    }
    cursor = index + match[0].length;
  }
  result += template.slice(cursor);
  return result;
}
