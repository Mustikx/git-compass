# Git Compass launch kit

Everything here is a draft for you to edit and post yourself. Nothing has been published.

## Order of work

1. ~~Record the GIFs~~ Done: six GIFs are in `media/` and in the README. Worktrees is still to record (record it on your own machine so the folder path looks normal).
2. Push the branch and merge it, so the GIFs exist on GitHub. The Marketplace loads README images from GitHub.
3. Release a new version (`npm run release`) so the Marketplace and Open VSX pages show the new title, description and README.
4. Update the GitHub repo description and topics (command below).
5. Tell your team and friends first, and ask them to try it and leave a rating. A listing with a few ratings does much better.
6. Post on Reddit, then Hacker News and dev.to, a few days apart, not all on one day.
7. Product Hunt last, once you have ratings and GIFs.

## GIF shot list

Use a small, clean demo repo (your `git-compass-playground` works). Set the VS Code window to about 1280×800, use a dark theme, hide the minimap and close unrelated panels. Keep each clip 5–10 seconds, no typing pauses, under 5 MB. Tools on Linux: **Peek** or **Kooha**; convert and shrink with `gifski` or `ffmpeg`.

| File | What to show |
|---|---|
| `hero.gif` | Open the Commit Graph, click a commit, then switch to Launchpad showing pull requests grouped by status. This is the one most people will see. |
| `undo.gif` | Make a bad commit, run **Undo Last Action**, show the "what will change" message, confirm, and the commit is gone with changes still staged. |
| `recovery.gif` | Delete a branch, open the Recovery view, restore it. |
| `blame.gif` | Move the cursor through a file with current-line blame, hover to show the card, then toggle the heatmap. |
| `conflicts.gif` | A rebase with conflicts: the Conflicts view shows "Rebasing feature onto main (2/5)", accept a side, Continue. |
| `prepush.gif` | Commit a `console.log` and push. The pre-push check catches it and asks. |
| `worktrees.gif` | Create a worktree from a branch and open it in a new window. |

## GitHub repo settings

```bash
gh repo edit prashanthviru/git-compass \
  --description "Free Git toolkit for VS Code: commit graph, blame, file history, worktrees, undo, pre-push checks and a GitHub/GitLab PR Launchpad. Works on private repos, no account." \
  --add-topic vscode --add-topic git-graph --add-topic gitlab --add-topic developer-tools
```

Also upload a social preview image (Settings → Social preview, 1280×640) with the icon, the name and one line: "Free Git toolkit for VS Code."

---

## Reddit: r/vscode

**Title:** I built a free Git extension with a commit graph, worktrees and PR Launchpad that work on private repos

**Body:**

Hi r/vscode, I've been building Git Compass, a free Git extension for VS Code (and Cursor, VSCodium, Windsurf via Open VSX).

I wanted the commit graph, visual file history, worktrees and a pull request inbox on my work's private repos without a subscription, so I built them. No account, no telemetry.

Things I use every day:

- **Undo Last Action**: undoes a commit, amend, merge, pull, rebase or reset, and tells you exactly what will change first
- **Recovery view**: restore deleted branches or go back to any point
- **Pre-push checks**: catches secrets, `console.log`, conflict markers and wrong-identity commits before you push
- **Launchpad**: your PRs grouped as Needs Review / Blocked / Ready to Merge (GitHub and GitLab)
- **Git identities**: switch between personal and work accounts per repo

[GIF]

Marketplace: https://marketplace.visualstudio.com/items?itemName=Prashanthviru.git-compass
GitHub (MIT): https://github.com/prashanthviru/git-compass

It's still early, so I'd really like feedback: what's missing, what's confusing, what breaks.

> Also fits r/git (lead with Undo and Recovery) and r/webdev (lead with pre-push checks). Read each subreddit's self-promotion rules before posting, and don't post the same text everywhere on the same day.

## Hacker News

**Title:** Show HN: Git Compass – free Git graph, worktrees and PR launchpad for VS Code

**First comment (post it yourself right after submitting):**

I built Git Compass because the Git features I used most in VS Code (commit graph, worktrees, a PR inbox) needed a paid plan on private repositories.

It runs the Git that VS Code already uses, talks to GitHub/GitLab only through your own `gh`/`glab` CLI, has no server and collects no telemetry. AI features are off by default and you bring your own provider, including local ones like Ollama.

The part I'm proudest of is Undo Last Action: it reads the reflog to work out what the last operation was (commit, amend, merge, rebase, reset, squash…), explains what undoing it will change, and saves a backup so the undo itself can be undone.

MIT licensed. Happy to answer questions about how any of it works.

> Post on a weekday morning, US Eastern time. Stay around for the first 2–3 hours to reply.

## dev.to / Hashnode article

**Title:** How to undo (almost) any Git mistake from VS Code

**Outline:**

1. The problem: `git reset --hard` panic, a bad rebase, a deleted branch.
2. What Git already keeps for you: the reflog, in plain words.
3. Doing it by hand: `git reflog`, `git reset`, `git branch <name> <sha>`, with examples.
4. Doing it with one click: Undo Last Action and the Recovery view in Git Compass (GIFs).
5. Habits that prevent it: pre-push checks, worktrees instead of stashing.
6. Link to the extension.

**Tags:** `git`, `vscode`, `productivity`, `beginners`

More article ideas, one per week:
- Git worktrees: stop stashing when you switch tasks
- Keep work and personal Git accounts apart in VS Code
- Catch `console.log` and secrets before you push
- Resolve rebase conflicts without fear

## X / LinkedIn posts

**Launch post:**
> I just shipped Git Compass, a free Git toolkit for VS Code.
>
> Commit graph, blame, worktrees, a PR Launchpad and undo for any Git mistake. Works on private repos, no account, no telemetry.
>
> [GIF]
> https://marketplace.visualstudio.com/items?itemName=Prashanthviru.git-compass

**Feature posts (one a week, each with its GIF):**
- "Made a bad commit? Undo Last Action reverses it and keeps your changes staged."
- "Accidentally deleted a branch? Git Compass's Recovery view brings it back."
- "Pushed a `console.log` again? Pre-push checks catch it first."
- "Personal and work GitHub accounts on one machine? Git Compass switches identity per repo."

## Product Hunt

- **Tagline (60 chars max):** Free Git graph, undo and PR launchpad for VS Code
- **Description:** Git Compass is a free, open-source Git toolkit for VS Code and Open VSX editors: commit graph, blame, file history, worktrees, undo for any Git mistake, pre-push checks and a GitHub/GitLab pull request Launchpad. Works on private repositories with no account and no telemetry.
- **First comment:** why you built it (same story as the HN comment), and ask for feedback.
- **Assets:** icon, 3–5 screenshots at 1270×760, the hero GIF.

## Awesome lists

Open a pull request adding one line to lists such as `viatsko/awesome-vscode` (check each list's contributing rules first):

```markdown
- [Git Compass](https://marketplace.visualstudio.com/items?itemName=Prashanthviru.git-compass) - Free commit graph, blame, file history, worktrees, undo and a pull request Launchpad.
```

## Ongoing

- Reply to every issue and review quickly. Early users who feel heard become the ones who recommend it.
- Add a short note in VS Code's "What's new" style to the CHANGELOG each release, and share one feature from it.
- After a few releases, ask happy users (in an issue or the README) for a Marketplace rating.
- Answer Stack Overflow questions about git undo, worktrees or blame, and mention Git Compass only where it really solves the question.
