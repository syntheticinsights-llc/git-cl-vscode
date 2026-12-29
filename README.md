# git-cl for VS Code

Manage [git-cl](https://github.com/BHFock/git-cl) changelists directly in VS Code. Organize your working changes into logical groups for focused commits — no Python dependency required.

## Features

- **Repository-focused Changelists view** — Dedicated view container with a **Changelists** list paired with a **Files** tree for the selected group; changelists that share a name prefix can fold into collapsible groups. Lives in the bottom Panel by default (side-by-side: changelists on the left, files on the right), and can be dragged into the Primary or Secondary Side Bar where VS Code automatically stacks them top-to-bottom.
- **Repository navigation and favorites** — When the workspace contains more than one repository, a native **Repositories** column joins the left side. A repository with changelists shows its active changelist count (the same basis as the Changelists badge, excluding Archived, Unassigned and prefix headers); a repository with no changelists but changed files shows its changed-file count; a clean repository shows only its name. Row order layers favorites first, then repositories with changelists, then repositories with only changed files, then clean repositories, sorting each layer by repository name so count changes never reshuffle a layer. Hovering a row shows the repository name, full changelist and changed-file counts, and root path. Click a row to make it active; the star action adds or removes a favorite, which stays visible and persists by repository root. Favoriting only reorders the navigation column and never changes the current changelist or files view. Single-repository workspaces show Changelists, Files, and Changes without the Repositories column, and the Repositories view can be collapsed, resized, or hidden with VS Code's own view controls.
- **Changes view (real index)** — A native **Changes** column sits to the right of Files and follows the active repository rather than the selected changelist. It shows the repository's real index, not a changelist subset: **Staged Changes** (expanded by default) lists HEAD→index changes and **Changes** (collapsed by default) lists index→working-tree changes, each with a file count and per-file status. A partially staged file appears in both sections with a diff on each side. Rows show enough of the path to tell same-named files apart; use the **−** button on a staged file to unstage it, the **−** button on the Staged Changes header to unstage the whole repository index without touching the working tree or changelist assignments, or the **+** button on an unstaged file to stage it. Click a file to open its Staged or Unstaged diff, and use the refresh button in the view title to reload. Per-repository expansion state is remembered. Conflicted files are marked as conflicts, open their working copy instead of a diff, and do not offer stage/unstage actions; unstaged and staged entries keep git's own rename pairing so actions never touch unrelated files.
- **Commit from an editor** — The **✨** button in the Changes view title opens a native VS Code editor for the active repository's commit message. An existing draft for that repository is restored first; otherwise Copilot generates a message from the staged diff through VS Code's public Language Model API (`vscode.lm`, vendor `copilot`), reading only staged changes and never reading or writing the built-in Source Control message box. If Copilot is unavailable, denied, or fails, the editor still opens for manual entry and explains why. Messages can span multiple lines, and the staged files are listed below as `#` comments that do not become part of the commit message; `#` lines in your own message are kept. Edits auto-save as a draft per repository; closing, reloading, or moving the editor never commits. Only the editor title ✓ or `Cmd+Enter` (`Ctrl+Enter` on other platforms) commits the real staged index with normal Git hooks, without adding anything. A commit proceeds only when the staged file list shown in the editor matches the real staged index; if they differ — including content changes to the same paths — the file list is refreshed and you press ✓ or `Cmd+Enter` again once it matches. Commits are refused for an empty message, no staged changes, unresolved conflicts, or an in-progress merge/rebase/cherry-pick/revert/bisect.
- **Per-repository memory** — The **Changelists** column shows only the active repository's changelists and remembers its selected changelist and expanded or collapsed groups independently for every repository; reloading restores the active repository and its selection. Empty repositories can still be selected and favorited without borrowing another repository's changelists.
- **Drag and drop across views** — Drag files or folders from the **Files** view onto any changelist (or **Unassigned**) in the **Changelists** view to reassign them within the same repository.
- **Add files from anywhere** — Right-click files in the built-in Git Changes section or in **Unassigned** to assign them to a changelist.
- **Stage, diff, revert per changelist** — Changelist rows keep inline copy and archive buttons, with staging, unstaging, disbanding, and other operations on right-click. The **Files** title shows staging progress and offers **+** / **−** for the selected changelist, while each file row shows only the applicable **+** and/or **−** actions for its unstaged, staged, or partially staged state; **×** still removes the file from its changelist, and clicking the file or right-clicking **Open Diff** opens its diff.
- **Archived branches** — Archive a changelist into a single-commit Git branch under `git-cl/<name>` without switching branches, then push it to a remote, fetch archives pushed elsewhere, inspect its files and read-only diffs, restore it into the working tree as unstaged changes, or delete local/remote copies. The **Archived** section sits below **Unassigned**, collapses and remembers its state, and stays hidden until at least one archive exists; a **Fetch Archived Changelists** title action also works before any archive is present.
- **Auto-refresh** — Updates automatically when `cl.json` changes on disk (e.g. from the CLI tool) or when git status changes.
- **Prefix grouping** — Changelists that share a leading name prefix (the numbered steps of one task, or its handoff documents) fold under a collapsible header, nesting one level where the prefix branches again, so a long list reads as a few families. Turn it off with `git-cl.groupChangelists`.
- **Color-coded icons** — A changelist named after `handoff`, `l10n`, `fix`, `refactor`, `test`, or `docs` gets a matching role icon and color; plain changelists and group headers are tinted as well.
- **Fully interoperable** — Reads and writes the same `.git/cl.json` and reads archive branches from Git refs as the CLI, so you can use both tools side by side.

## Installation

### From VSIX (local build)

```sh
pnpm install
pnpm run package
code --install-extension "$(ls -t git-cl-vscode-*.vsix | head -n 1)"
```

### Development

```sh
pnpm install
# Press F5 in VS Code to launch the Extension Development Host
```

## Usage

Open a workspace that contains a `.git` directory. The extension activates automatically and adds a **Changelists** container to the bottom Panel (drag its tab into either Side Bar anytime if you prefer vertical stacking). When the workspace contains more than one repository, the bottom Panel shows four columns from left to right: **Repositories**, **Changelists** for the active repository, **Files** for the selected changelist, and **Changes** for the active repository's real index. Click a repository row to switch repositories; use the star action on the row to add or remove a favorite, which moves the row into the favorites group at the top without changing what you are viewing. Repositories with changelists lead over those with only changed files, which lead over clean repositories; each layer is ordered by repository name, and each row shows its priority count above or just its name when clean. Hover a row for the repository name, complete changelist and changed-file counts, and root path. The active repository and each repository's selected changelist, collapsed groups, and Changes section expansion are remembered across reloads. With a single repository the Repositories column is hidden automatically, leaving Changelists, Files, and Changes.

### Changes view

The **Changes** column always shows what the active repository's index will really commit, regardless of which changelist is selected. **Staged Changes** compares HEAD with the index and **Changes** compares the index with the working tree, including untracked files. Staging or unstaging a changelist, editing files externally, or using the per-file **+**/**−** buttons updates the view from the existing refresh cycle. The **−** button on the **Staged Changes** header unstages every staged entry in that repository using path-scoped resets while leaving working-tree files and changelist assignments as they are. Conflicted entries are marked `conflict` and open the working file for resolution; they do not offer stage/unstage buttons. Every stage or unstage action in the view, including per-file **+**/**−** and the header **−**, refuses while unresolved conflicts or an in-progress merge/rebase/cherry-pick/revert/bisect is present so merge state is not damaged. The view title's refresh button reloads the active repository; the **✨** button opens the repository's commit message editor.

#### Commit message editor

The commit editor is bound to the repository that was active when you opened it, so switching repositories or refreshing views never retargets a commit. It uses an in-memory native VS Code document, not a webview or modal form. Drafts are stored per repository and restored before Copilot is asked to generate a message. The generated message only sees the staged diff; binary files appear as Git's normal binary notice rather than contents, and the diff is truncated if very large. Copilot access and model availability are controlled by VS Code; the editor never touches the built-in Source Control commit box or its draft.

Closing the editor with the tab **×**, closing the window, moving the tab, or reloading VS Code does not commit. Reloading discards stale in-memory editor tabs, while the saved draft is restored the next time you click **✨**; a successful commit closes every split copy of that editor document. Commit explicitly with the **✓** button in the editor title (bound to that editor's resource) or `Cmd+Enter` (`Ctrl+Enter` on Windows/Linux), which only applies while the focused editor is a commit message editor. The commit runs `git commit` on the existing index, so hooks run normally and nothing is added. The staged file list is generated from the real staged index when the editor opens, including when restoring a draft. If the staged index changes (paths or file contents) while editing, the comment list updates and the editor warns you; pressing ✓ or `Cmd+Enter` again commits once the list matches the real index. A commit is also refused if the editor was closed, the message changed before the commit completed, or the trailing marker and file comment list were removed or altered (line ending normalization and trailing newlines are allowed), so comment lines cannot leak into the commit message. Failures (for example a rejected hook) leave the editor open so you can keep editing and retry.

### Files view staging

The **Files** title reports the selected changelist's staging progress, such as `3 of 8 staged`; partially staged files are counted separately as `1 partial` and never count as fully staged. Line stats and the repository label stay alongside it, and the file count is not repeated. The title's **+** and **−** buttons appear only when the selected changelist has unstaged or staged content and operate on the whole changelist.

File rows expose only their applicable staging actions: **+** when the row has unstaged changes, **−** when all its changes are staged, both **+** and **−** when it is partially staged, and neither when it has no changes. The **×** inline button still removes the file from its changelist; there is no inline diff button, so click the file or use right-click **Open Diff**. Conflicted rows offer no staging actions. Staging a row stages all of its remaining changes, and unstaging a row reverts only that row's staged changes; both use literal path-scoped Git commands that handle Git renames, merged rename pairs, special filenames, untracked files, partial staging, and repositories with no HEAD, without touching other files, changelists, or the working tree. Operations are refused with an explanation during an in-progress merge/rebase/cherry-pick/revert/bisect or while unresolved conflicts exist. Archived branches are read-only and have no staging actions; **Unassigned** has no whole-changelist staging, while its **+** still adds files to a changelist.

Files whose only changes are import statements in supported Dart and TypeScript files (`.dart`, `.ts`, `.tsx`) fold into an **Import-only changes** group at the end of the Files view. The group is collapsed by default, except when every file in the selected changelist or Unassigned belongs to it; its expansion is remembered once you expand or collapse it manually. The row shows the file count and, for a changelist, the same **+** / **−** actions as its files to stage or unstage the whole group; Unassigned offers none. Expanding keeps the current Tree or List layout, files open their diffs as usual, and the title's file count and line stats still include the grouped files. Dragging the group, removing it from a changelist, or adding its Unassigned files affects all files in the group like a folder row. Export changes, moved files, and ambiguous cases stay in their normal positions; archived branches are unchanged.

### Adding files to a changelist

- Right-click a file in the built-in **Changes** list and select **Add to Changelist**.
- Or select **Unassigned** in the **Changelists** view and right-click (or drag) files from the **Files** view.
- Or run `git-cl: Add to Changelist` from the Command Palette.

You'll be prompted to pick an existing changelist or create a new one. Files can only belong to one changelist at a time — adding a file to a new changelist silently moves it.

### Changelist operations

Each active changelist row keeps two inline buttons:

| Button | Action |
|--------|--------|
| **copy** | Copy the changelist name or a review prompt for it |
| **archive** | Pack the changelist's changes into a `git-cl/<name>` archive branch and withdraw them from the working tree |

Right-click a changelist row for the remaining operations:

- **Stage Changelist** / **Unstage Changelist** — Stage every unstaged change in the changelist, or unstage only its staged changes. This shares its semantics with the **Files** title **+** / **−** buttons and leaves the working tree and other changelists untouched. Archived branches and **Unassigned** do not offer these actions.
- **Disband Changelist** — Disband the changelist (files return to Unassigned, changes are kept).
- **Prune Unchanged Files** — Drop files that no longer have git changes from the changelist.
- **Diff Changelist** — Open diff tabs for every file in the changelist.
- **Copy from Changelist…** — Copy the changelist name or review prompt.
- **Checkout (Revert) Changelist** — Discard all changes, reverting files to HEAD.

Commits use the unified **Changes** view entry: the title **✨** button and commit message editor.

The Changelists view title actions — **Prune Unchanged Files in All Changelists**, **Fetch Archived Changelists**, **Disband All Changelists**, and **Edit Review Prompt Template** — act only on the active repository shown in that column.

### Archived branches

Archiving a changelist creates a single snapshot commit on `git-cl/<name>` whose parent is the current `HEAD` and whose tree overlays the changelist's changed files onto `HEAD`. It stages files through a temporary index, restores the changelist's files in the working tree and real index to `HEAD`, and removes the changelist from `.git/cl.json`; other changelists and staged files in the real index stay untouched. If the name already exists locally or as a remote-tracking branch, you are prompted to rename it instead of overwriting.

Archived rows display the name without the `git-cl/` prefix, a sync state — `local`, `synced`, `remote`, or `diverged` — and file/line counts. `local` rows offer **Push** and **Restore** inline, `synced`/`remote` rows offer **Restore**, and right-click offers **Restore Archive**, **Push to Remote** (local only), **Delete Archive**, and **Copy Branch Name**. A `diverged` row warns that local and remote commits differ, restores from the local snapshot, never force-pushes, and can delete local-only to resolve the split. Archiving uses `origin` when present, otherwise a sole remote; multiple remotes without `origin` require configuring `origin` before push/fetch.

Selecting an archived row shows its file tree or list (following **Tree** / **List** mode) with change status and line stats; clicking a file opens a read-only diff against the archive's parent commit. **Restore** applies the snapshot as a 3-way merge onto the current working tree while keeping other staged changes intact and stops atomically if any file conflicts; restored files become unstaged changes in a chosen changelist, and the archive branch is kept. **Delete Archive** asks for confirmation: local-only deletes the local branch, remote-only deletes the remote branch, and `synced`/`diverged` offer **Delete Local Only** or **Delete Local and Remote**.

### Grouping and icons

Changelists that share at least two leading dash-separated name segments fold under one collapsible header — for example `filter-title-flight-1-label-api` and `filter-title-flight-2-hero` under `filter-title-flight`. A header only stands where the shared prefix branches, and it may nest one level: `task-history-1-timeline`, `task-history-1-status` and `task-history-2-x` fold into `task-history`, with `task-history-1` folding its own two rows inside; rows that would need a third header stay flat. Groups are listed above ungrouped changelists; each header sums the files and line counts beneath it, and folded rows show only the part after their nearest header's prefix. A name that shares no such prefix stays flat, and archived rows stay in their own **Archived** section rather than being folded. Grouping is display-only: it never changes which changelist owns a file. Set `git-cl.groupChangelists` to `false` for a flat list.

Rows are color-coded by role words in the name, matched as whole dash-separated segments: `handoff` (book), `l10n`/`i18n`/`intl`/`locale` (globe), `fix`/`bugfix`/`hotfix` (bug), `refactor` (wrench), `test`/`spec` (beaker), and `docs`/`readme` (document). Other changelists and group headers are tinted as well; **Unassigned** stays neutral.

## Commands

All commands are available via the Command Palette (`Ctrl+Shift+P` / `Cmd+Shift+P`) under the `git-cl` category:

| Command | Description |
|---------|-------------|
| `git-cl: Add to Changelist` | Add files to a changelist |
| `git-cl: Remove from Changelist` | Remove files from their changelist |
| `git-cl: Disband Changelist` | Disband a changelist, keeping its changes |
| `git-cl: Disband All Changelists` | Disband all changelists in the active repository, keeping their changes |
| `git-cl: Prune Unchanged Files` | Remove unchanged files from a changelist |
| `git-cl: Prune Unchanged Files in All Changelists` | Remove unchanged files from every changelist in the active repository |
| `git-cl: Stage Changelist` | Stage unstaged changes in the selected or clicked changelist |
| `git-cl: Unstage Changelist` | Unstage staged changes in the selected or clicked changelist |
| `git-cl: Diff Changelist` | Open diffs for all files in a changelist |
| `git-cl: Checkout (Revert) Changelist` | Revert files to HEAD |
| `git-cl: Show Changelist Status` | Show formatted status in the output panel |
| `git-cl: Archive Changelist` | Archive a changelist into a `git-cl/<name>` branch and withdraw its changes |
| `git-cl: Fetch Archived Changelists` | Fetch and prune archive branches from the configured remote |
| `git-cl: Push Archive to Remote` | Push a local archive branch to the remote (no force push) |
| `git-cl: Restore Archive` | Apply an archived snapshot into the working tree as unstaged changes |
| `git-cl: Delete Archive` | Delete a local or remote archive branch after confirmation |
| `git-cl: Copy Branch Name` | Copy `git-cl/<name>` to the clipboard |
| `git-cl: Copy from Changelist…` | Copy changelist name or review prompt |
| `git-cl: Edit Review Prompt Template` | Open or create the active repository's review prompt template |
| `git-cl: Refresh Changes` | Reload the Changes view for the active repository |

## Requirements

- VS Code 1.107+
- Git installed and available on `PATH`

## License

MIT
