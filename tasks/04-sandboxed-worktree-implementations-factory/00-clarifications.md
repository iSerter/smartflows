# Task Clarifications

- **Generated At:** 2026-12-22T02:54:35.539Z
- **Clarifier Agent:** `claude-opus`
- **Brief SHA-256:** `c05c2b0c15b1`

## sandbox-backend-scope: The brief lists four sandbox backends (Tart, Docker, Bubblewrap, RelayRunner) plus a fake test driver. Which ones should be fully built and tested in this phase, and which should only get the interface plus docs or stubs?

- **Why code cannot answer:** There is no sandbox code in the repo yet (no src/sandbox/). How much of this large backend surface ships now is a scope and priority call that only the user can make.
- **Default:** Fully build Tart (macOS) and Docker (Linux); Bubblewrap and RelayRunner get the driver interface, doctor detection and docs only
- **Options:**
  - Fully build Tart (macOS) and Docker (Linux); Bubblewrap and RelayRunner get the driver interface, doctor detection and docs only
  - Fully build all four backends (Tart, Docker, Bubblewrap, RelayRunner) now
  - Fully build Docker only (it works on macOS and Linux); Tart, Bubblewrap and RelayRunner come later
  - Fully build Tart only (the MacBook-first workflow); Linux backends come later
- **Answer:** **Fully build Tart (macOS) and Docker (Linux); Bubblewrap and RelayRunner get the driver interface, doctor detection and docs only** _(answered at 2026-12-22T03:54:49.901Z)_

## sandbox-cli-auth-bridge: Inside the sandbox, how should builder runs get the user's vendor CLI subscription login (~/.claude, $CODEX_HOME, agy/opencode auth) and the vendor CLI binaries?

- **Why code cannot answer:** This decides how far host credentials are trusted to leave the host. Neither the master plan nor the code says whether credentials are mounted, copied or kept on the host, or who supplies the VM/container image.
- **Default:** SmartFlows ships base images (Dockerfile + Tart image recipe) with the vendor CLIs preinstalled; host CLI auth directories are mounted read-only (or copied to a temporary location) per run, and nothing is written back
- **Options:**
  - SmartFlows ships base images (Dockerfile + Tart image recipe) with the vendor CLIs preinstalled; host CLI auth directories are mounted read-only (or copied to a temporary location) per run, and nothing is written back
  - The user supplies their own image or VM with the CLIs installed and logged in; SmartFlows only mounts the worktree, with no host credential bridge
  - Hybrid: the vendor CLI process runs on the host with mode 'write' confined to the worktree; only worktreeSetupCmd, checks and verifyCommands run inside the sandbox
- **Answer:** **SmartFlows ships base images (Dockerfile + Tart image recipe) with the vendor CLIs preinstalled; host CLI auth directories are mounted read-only (or copied to a temporary location) per run, and nothing is written back** _(answered at 2026-12-22T03:54:49.901Z)_

## hot-file-collision-policy: When parallel tasks in the same wave both change a shared hot file (lockfile, package.json, barrel export, generated schema), what should happen by default?

- **Why code cannot answer:** The brief lists several allowed strategies (re-prompt the builder to rescope, serialize hot-file updates, pause for a human) without picking a default. This is a product trade-off between automation and safety.
- **Default:** Serialize: merge the first task, then rebase the next task onto it and re-run its checks; pause for a human only if the rebase conflicts
- **Options:**
  - Serialize: merge the first task, then rebase the next task onto it and re-run its checks; pause for a human only if the rebase conflicts
  - Pause the wave right away and ask the human how to resolve it
  - Re-prompt the later builder to revert its hot-file edits and move them into a follow-up serialized step
- **Answer:** **Serialize: merge the first task, then rebase the next task onto it and re-run its checks; pause for a human only if the rebase conflicts** _(answered at 2026-12-22T03:54:49.901Z)_

## local-final-landing: In local mode (github.enabled: false), what should happen once every wave and the final integration review pass?

- **Why code cannot answer:** The non-goals rule out automatic merges to main without explicit approval, but they don't say whether SmartFlows offers an explicit human-triggered local merge or just leaves the branch. The primary checkout must never be touched either way.
- **Default:** Leave the verified smartflows/<slug> integration branch in place, mark the task 'ready to merge', and show copy-paste git commands; SmartFlows never merges it
- **Options:**
  - Leave the verified smartflows/<slug> integration branch in place, mark the task 'ready to merge', and show copy-paste git commands; SmartFlows never merges it
  - Also add an explicit, confirmation-gated 'smartflows land <slug>' command that fast-forwards a user-chosen target branch only when that is safe, without touching the primary checkout
- **Answer:** **Leave the verified smartflows/<slug> integration branch in place, mark the task 'ready to merge', and show copy-paste git commands; SmartFlows never merges it** _(answered at 2026-12-22T03:54:49.901Z)_
