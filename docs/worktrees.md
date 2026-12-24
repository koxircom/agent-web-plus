# Worktrees in Agent Web Plus

Agent Web Plus can show all Git worktrees for one project in the sidebar. Use this when you want to keep separate checkouts for different branches, while keeping the project's sessions grouped together.

## Parallel Development: Git Worktrees vs Short-Lease Cooperative Locks

For multi-session parallel work on the same repository, use **Git Worktree parallel development + short-lease auto-reclaiming locks only during shared-environment deployment windows**:

- **Parallel coding**: Create an isolated worktree (`<repo>-worktrees/<branch>`) per branch or task so sessions never step on each other's working tree or index without locking the whole repository.
- **Shared deployment windows**: Reserve cooperative locks (`resource_lock` / `odoo_addon_lock`) for windows where multiple sessions target a shared test environment (such as a shared Odoo container) or an exclusive external resource.
- **Short-lease self-healing**: Locks default to a 15-minute TTL with active-session heartbeat renewal and automatic release after idle grace (~2 minutes) or lease expiration. Operators can also inspect, reap expired leases, or force-release stale locks safely via two-step confirmation in **Settings → 协作接力**.

## When the Worktree Control Appears

The worktree switcher appears below the project picker when the selected directory is a Git repository root.

It is hidden when:

- `git` is not installed in the runtime environment (`/api/worktrees` returns `isGit: false`, `gitAvailable: false`, `unavailableReason: "git-not-installed"`, and a user-friendly `unavailableMessage`).
- The selected directory is not a Git repository (`gitAvailable: true`, `unavailableReason: "not-git-repo"`).
- The selected directory is inside a repository, but not the repository root.
- Git cannot read the repository's worktree list.

If you are inside a repo subdirectory, open the repository root from the project picker to manage worktrees.

## Switching Worktrees

Use the worktree switcher to choose which checkout Agent Web Plus should use for new work in that project.

Switching worktrees affects:

- New sessions started from the sidebar.
- The file Explorer.
- File mentions inserted from the Explorer.

Existing sessions stay grouped under the same project. Opening an existing session moves the effective working directory back to that session's checkout.

## Creating a Worktree

Choose `New worktree...` from the worktree menu and enter a branch name.

Agent Web Plus creates the checkout at:

```text
<repo>-worktrees/<branch>
```

For example, if the main checkout is:

```text
/srv/projects/agent-web-plus
```

and you create branch `codex/worktree-help`, the worktree is created under:

```text
/srv/projects/agent-web-plus-worktrees/codex-worktree-help
```

If the branch already exists, Agent Web Plus adds a worktree for that branch. If it does not exist, Agent Web Plus creates the branch from the current `HEAD`.

## Removing a Worktree

Use the remove button next to a non-main worktree to remove that checkout.

Removing a worktree does not delete:

- The Git branch.
- Agent Web Plus session history.
- The main checkout.

If the worktree has uncommitted or untracked files, Git refuses the removal. Agent Web Plus then offers a force remove action. Force removal discards the uncommitted files in that checkout, so use it only when you no longer need those changes.

## Sessions and Worktrees

Agent Web Plus groups sessions by project root, so sessions from the main checkout and linked worktrees appear together.

Each session still remembers the working directory it was created with. That means:

- A session started in a worktree continues to use that worktree path.
- A session started in the main checkout continues to use the main checkout.
- If a worktree has been removed, old sessions from it stay visible under the project so you can still find the history.

## Troubleshooting

**I do not see the worktree switcher.**
Select a Git repository root and ensure `git` is installed. Non-Git directories, missing `git` binaries (`unavailableReason: "git-not-installed"`), and repo subdirectories expose structured diagnostics instead of the switcher.

**A branch cannot be added as a worktree.**
Git allows a branch to be checked out in only one worktree at a time. Switch to the existing worktree for that branch, or remove it first.

**A removed worktree still shows up in Git.**
Git can keep prunable worktree records after a checkout disappears. Agent Web Plus filters those out of the switcher.

**The Explorer shows a different branch than the open chat.**
The Explorer follows the selected worktree. The chat follows the opened session. Click the session again to move the sidebar back to that session's checkout.
