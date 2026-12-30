# git-cl for VS Code

Manage [git-cl](https://github.com/BHFock/git-cl) changelists directly in VS Code. Organize your working changes into logical groups for focused commits — no Python dependency required.

## Features

- **Bottom-panel workbench** — A single **Changelists** panel hosts the whole workflow as one resizable three-column Webview: changelists on the left, the selected group's files in the middle, and staging / real index changes on the right. Drag the dividers to resize panes; double-click a divider to restore its default width.
- **Repository switcher** — The top bar shows every workspace repository as a compact capsule with its branch and changed-file count. Favorites stay first and persist by repository root; long lists expand in place, and narrow screens switch to a repository picker. The active repository is remembered across reloads.
- **Changelists and files** — Prefix-related changelists fold under group headers, and role words in names (`handoff`, `l10n`, `fix`, `refactor`, `test`, `docs`) map to distinct icons and colors. Expand Unassigned or Archived branches in the left column; the middle column shows the selected group as a tree or flat list with per-file status and line stats. Import-only changes in supported `.dart` / `.ts` / `.tsx` files fold into their own group.
- **Staging and commits** — The right column shows the repository's real index: **Staged** and **Unstaged** sections, with per-file and whole-list stage / unstage actions and a commit message box whose staged snapshot is guarded by a fingerprint. Conflicted entries open their working copy instead of a diff, and staging is refused while conflicts or a special Git state is in progress.
- **Native diffs** — Click a file in any pane to open VS Code's native side-by-side diff. Staged changes compare HEAD with the index, unstaged changes compare the index with the working tree, and working-tree files compare HEAD with the file. Clicking a file inside VS Code never leaves the editor; the browser version links to the configured editor URL.
- **Changelist operations** — Create, copy (name or rendered review prompt), prune unchanged files, disband, revert, stage or unstage a whole changelist, archive into a `git-cl/<name>` branch, push, fetch, restore, delete, and copy archive branch names. All actions live in each row's context menu and confirmation modal.
- **Archived branches** — Archived snapshots appear under their own collapsible section with sync state (`local`, `synced`, `remote`, `diverged`), file count, timestamp, push, restore, and delete actions. Selecting an archive previews its read-only file list and opens archived diffs against its parent commit.
- **Live refresh** — The extension watches `.git/cl.json`, HEAD, index, archive refs, and workspace files. External edits, terminal `git cl` commands, and panel writes all refresh the panel automatically; open native diff tabs also reload when HEAD or the index moves.
- **Independent Web version** — The same panel and API can run as a standalone HTTP service (`npm run build:server`, then `node dist/server.js`, default port `47700`) for browser access outside VS Code.

## Installation

### From VSIX (local build)

```sh
pnpm install
pnpm run package
code --install-extension "$(ls -t git-cl-vscode-*.vsix | head -n 1)"
```

### Local install and development

```sh
npm install
npm --prefix panel install
npm run build          # extension + CLI
npm run build:panel    # dist/panel.html
npm run build:server   # dist/server.js
npm test
npm run install-local  # packages the VSIX and installs it into local editors
```

Press `F5` in VS Code to launch the Extension Development Host.

## Usage

Open a workspace containing a `.git` repository. The extension activates automatically and adds the **Changelists** panel to the bottom Panel. For a single repository the top bar shows its name and branch; with multiple repositories it shows capsules you can click to switch. Use the star to favorite or unfavorite a repository, the refresh button to reload immediately, and the panel's own controls to manage changelists, files, staging, and archives.

- Select a changelist, Unassigned, or an Archive in the left column to load it in the middle column.
- Click a file row to open its diff; use the row's **⋯** menu for staging, removal, moving between changelists, or opening the source file.
- Use the right column to write a commit message and commit staged changes, or to stage / unstage individual files, tree directories, or the whole index.
- Drag between resizable columns; width ratios are remembered per Webview.

### Review prompt template

The CLI `git cl review-prompt` and the panel's **Copy Review Prompt** action read `git-cl.review.templateFile` from the repository's `.vscode/settings.json` (default `.vscode/git-cl-review-prompt.md`). Run **git-cl: Edit Review Prompt Template** from the Command Palette to create or open the active repository's template.

## Configuration

| Setting | Default | Description |
|---|---|---|
| `git-cl.review.templateFile` | `.vscode/git-cl-review-prompt.md` | Review prompt template path relative to the repository root. Supports `{{changelist}}` and `{{files}}` placeholders. |

## Commands

The panel covers the changelist workflow; one editor-side command remains in the Command Palette under the `git-cl` category:

| Command | Description |
|---|---|
| `git-cl: Edit Review Prompt Template` | Create or open the active repository's review prompt template |

## Requirements

- VS Code 1.107+
- Git installed and available on `PATH`

## License

MIT
