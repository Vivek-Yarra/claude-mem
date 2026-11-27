# Plan: move the claude-mem fork onto upstream v16.1.6

Status: plan only, nothing executed. Written 2026-11-27 from read-only inspection of `C:/workspace/claude-mem-pinned`, the fetched upstream refs, and the live data dir (DB opened read-only).

Baseline at time of writing:
- `pinned` = `fork/pinned` = **0cabeb6f7** ("local: version 15.0.9"). The live worker still reported 15.0.8 (`plugins\cache\vivek-claude-mem\claude-mem\15.0.8`) until sessions reload. Install id `claude-mem@vivek-claude-mem`, declared in `~/.claude/settings.json` `extraKnownMarketplaces` with `autoUpdate: true`.
- Merge-base 0e7de4ee4 (v15.0.1). `upstream/main` = 372dbab0b = `v16.1.6` (ed2c04110) + 2 commits (iMessage observer, Mac app; #6457/#6482).
- Live DB: `schema_versions` max 67, `user_version` 67, `auto_vacuum` 0, WAL, 394,242 pages of 4 KiB. Rows: observations 139,777, tool_uses 131,638, sdk_sessions 2,564, user_prompts 22,291, session_summaries 14,328. `tool_uses` still has the old `UNIQUE(content_session_id, tool_use_id)` plus the fork's two covering indexes. Disk C: 123 GB free.

## 1. Goal and non-goals

**Goal:** run upstream **v16.1.6** plus the smallest set of fork patches that keeps today's behaviour: the vivek-claude-mem marketplace, telemetry off, async session-init, hidden promos, quota guard off, and the Windows performance/correctness fixes. Stage on a non-deployed branch (`pinned-v16`); move `pinned`, which deploys, only after the section 6 gate passes.

**Non-goals:**
- No upstream PRs or issues; third-party bugs are fixed in the fork.
- No pushes to `main`.
- Don't track `upstream/main` past v16.1.6 (the 2 iMessage/Mac-app commits are excluded).
- No new features: v16 features (My Work, media capture, deliverables, cloud import) stay at defaults or are switched off by settings.
- Chroma remote mode is not re-validated beyond "the worker starts" (UNVERIFIED on v16).
- No reuse of the stale `pinned-next*` branches.

## 2. Inventory of fork patches (0e7de4ee4..pinned, 56 commits, oldest first)

Status: **already upstream** (equivalent found by `--grep '#NNNN'`, src patch-id compared) / **superseded** (upstream solves the same need differently) / **still needed** / **obsolete**. Action: drop / re-apply (clean cherry-pick) / rewrite (hand port).

| # | Commit | Purpose | Status vs upstream/main | Action |
|---|---|---|---|---|
| 1 | c227b0bf9 | Trim plugin skills to 6 | Superseded by 333e22025 (#5837, `CLAUDE_MEM_SKILLS_DISABLED`, applied by `ensure-launcher.ts:240`; `RUNTIME_REQUIRED_SKILLS` protects mem-search, how-it-works, request-progress, owner-goals). Upstream also added `backup-setup`, `owner-goals`, `request-progress`, which the build and My Work need (`build-hooks.js:902`). | Drop; set `CLAUDE_MEM_SKILLS_DISABLED` in settings.json (needs `skill-selection.ts` routed through the marketplace constant, #12) |
| 2 | d1c571ad6 | UserPromptSubmit session-init `async: true` | Still needed: upstream hooks.json has no `async` on session-init (`build-hooks.js:263`) | Rewrite (generator manifest moved; regenerate hooks.json, update test expectations) |
| 3 | 72c28452b | Telemetry default OFF | Still needed: upstream `consent.ts:71` still returns `{ enabled: true, source: 'default' }` | Re-apply |
| 4 | 9e4ba0263 | Bound Windows Bun discovery (#4966) | Already upstream: 8eb3dabce (larger upstream version) | Drop |
| 5 | cfdf4ce74 | Marketplace rename, first attempt | Superseded by #12 (reverted by #9) | Drop |
| 6 | d718f1dce | Add LOCAL-BUILD.md | Doc | Fold into the new LOCAL-BUILD commit |
| 7 | 6e4d07534 | LOCAL-BUILD wording | Doc | Fold |
| 8 | fb367d411 | Rebuild plugin artifacts | Obsolete | Drop |
| 9 | 21a2cd990 | Revert rename | Obsolete | Drop |
| 10 | 7867bf581 | Rebuild artifacts | Obsolete | Drop |
| 11 | f830cccf8 | LOCAL-BUILD cutover notes | Doc | Fold |
| 12 | 9216dbc10 | Marketplace name `vivek-claude-mem` via one constant, legacy fallback | Still needed. Upstream now has **118 `thedotmack` refs in 43 src files** (66 in 29 at v15.0.1). 14 new files, incl. `cli/hook-entry.ts`, `npx-cli/commands/doctor.ts`, `services/auto-update/{apply,check,state-file}.ts`, `shared/claude-code-plugin-paths.ts`, `shared/known-marketplace-location.ts`, `shared/skill-selection.ts`, UI files; new `plugin/hooks.json` (Devin) and the `ContextBuilder.ts:79` VERSION_MARKER_PATH | **Rewrite** (largest item) |
| 13 | 449d5a998 | Context-read worker gets the DB path via workerData; `resolveDataDir` reads env by computed key (oven-sh/bun#34210) | Still needed: upstream `ContextReadWorkerClient.ts:171` workerData carries only `contextPlaceholderNonce`; `resolveDataDir` moved to `shared/data-dir.ts` (53cadcd44) and still reads `process.env.CLAUDE_MEM_DATA_DIR` literally | Rewrite (target data-dir.ts) |
| 14 | 860c5f9a0 | Timeline CTE in index order (#4974) | Already upstream: fe156e0ed (identical) | Drop |
| 15 | 04050dfd1 | Context cache render order (#4971) | Already upstream: 82baac7fd (superset) | Drop |
| 16 | e846aec45 | Chroma writer-lock stat (#4952) | Already upstream: 20fcec542 (identical) | Drop |
| 17 | fa38f0063 | `/api/mcp/toggle` cross-origin guard (#4944) | Already upstream: 19303b48b (identical) + 8c100a6a1 | Drop |
| 18 | 4b2ff828f | Quota-cooldown orphan recovery (#4690) | Not upstream. **Conflicts by design** with a9f5acd1d (#5347, live-only observer: quota/auth backlogs are discarded, never replayed) and df3515a52 (#5321, committed replays suppressed after restart) | **Drop (D1)** |
| 19 | 42428269b | Orphan recovery pages past skipped sessions | Follows #18 | Drop (D1) |
| 20 | 197e397e3 | Windows tree-kill reaps descendants (ryanmcafee) | Still needed: upstream `kill-process-tree.ts:225-234` is still a bare `taskkill /T /F`; upstream added `handleTaskkillFailure` (7110d531d, f239f0479) | Rewrite, keep author |
| 21 | 8b10c0325 | Isolate the Bun transpiler cache for test runs | Still needed; `npm test` is now `bun scripts/test-lanes.ts fast` (aed031665) | Rewrite (wrap test-lanes) |
| 22 | fd6fab447 | Rebuild | Obsolete | Drop |
| 23 | b51221f7b | LOCAL-BUILD pinned-next | Doc | Fold |
| 24 | af0acc0dd | Health responsive during search (#4950) | Already upstream: 37c872261 (superset) | Drop |
| 25 | 8d0d55de7 | FTS bounded matches (#4956) | Already upstream: e5c8105dc (identical) | Drop |
| 26 | f1df2ae02 | Widen semantic candidates (#4960) | Already upstream: d8efa528a (identical) | Drop |
| 27 | 2c8b90641 | Progressive-search timeout surfaced (#4939) | Already upstream: 6bd2910fe (superset) | Drop |
| 28 | d3b47fb83 | Claude credential fallbacks (#4941) | Already upstream: f3a063f1e (identical) | Drop |
| 29 | e8f581689 | Windows combined-installer tests (#4945) | Already upstream: 874f87a04 (identical) | Drop |
| 30 | 8cb4ae52f | Rebuild | Obsolete | Drop |
| 31 | 974aa67a4 | LOCAL-BUILD pinned-next2 | Doc | Fold |
| 32 | de6f1e75f | Version 15.0.2 | Obsolete | Drop |
| 33 | 1f669adf2 | ensure-launcher treats a hard link as the launcher | Obsolete: `~/.local/bin/claude-mem.exe` hard link is gone (checked 2026-11-27) | Drop |
| 34 | 2a4b876c0 | Version 15.0.3 | Obsolete | Drop |
| 35 | 8ed52b1b6 | `CLAUDE_MEM_HIDE_PROMOS=1` | Still needed (anchors `pro-promo.ts:65 proTrialLine`, `teambrain.ts:484`) | Re-apply, then re-grep v16 for new promo lines (UNVERIFIED that there are none) |
| 36 | 6b47ba072 | Version 15.0.5 | Obsolete | Drop |
| 37 | 83b25c3e1 | `CLAUDE_MEM_QUOTA_GUARD_OFF` | Still needed (`localGuard()` at `RateLimitStore.ts:580`) | Re-apply, squash #39 and #40 |
| 38 | 3335d56d1 | Version 15.0.6 | Obsolete | Drop |
| 39 | 5669cd992 | Test preload unsets QUOTA_GUARD_OFF | With #37 | Squash |
| 40 | d1ce5670f | QUOTA_GUARD_OFF as a settings key | With #37 | Squash |
| 41 | eb30292be | Version 15.0.7 | Obsolete | Drop |
| 42 | 4b3933d93 | No port-change hint when the listener may be our own busy worker | Still needed; `worker-utils.ts` has 9 upstream commits incl. b784dd7eb | Rewrite, squash #52 |
| 43 | 405b12ec7 | Skip express.static for `/api/*` | Still needed (`middleware.ts:79`); the 276d96c94 token guard now runs first (`middleware.ts:43`) | Rewrite, squash #51 |
| 44 | 52d9e5fb0 | Port tests stop spawning real daemons | Superseded (likely) by b784dd7eb: `spawnDetachedWorkerDaemon` now calls `spawnHidden` (mocked by the test) | Drop; confirm in G1 by counting daemons |
| 45 | 1144abf7b | Covering indexes for the orphan scan + 64 MiB cache_size | Indexes obsolete if D1 = drop; cache_size not upstream | Rewrite: keep cache_size only (D3) |
| 46 | 48689d580 | bun:ffi native Windows start-token/name probe | Still needed; 185c73349 (UTC pin) leaves the Windows token format byte-for-byte unchanged | Rewrite: squash #46, #50, #53 |
| 47-49 | 292ea02d2, 8d1818fd2, e7280ade2 | Merge commits | No content | Drop |
| 50 | 409552bc8 | CIM re-check before declaring PID reuse | Still needed. **Collides** with 185c73349, which replaced the same `===` comparisons with `isSameProcessStartToken` | Rewrite: wrap `isSameProcessStartToken`, CIM re-check only on a win32 native mismatch |
| 51 | bfcf48045 | Static skip in ViewerRoutes too | Upstream `ViewerRoutes.ts:233` | Squash into #43 |
| 52 | 0fa44ec5d | Name a foreign program holding the port | Still needed; `port-reclaim.ts` changed by 185c73349 and 26b08c01a | Squash into #42 |
| 53 | 9ebfa8585 | Keep bun:ffi out of the Node MCP bundle | With #46; `worker-service.ts` has 57 upstream commits | Squash into #46, re-find the `main()` hook point |
| 54 | f8e86f0e1 | Version 15.0.8 | Obsolete | Drop |
| 55 | ee008f3be | Pace the orphan scan | Follows #18 | Drop (D1) |
| 56 | 0cabeb6f7 | Version 15.0.9 | Obsolete | Drop |

Totals: 11 already upstream, 3 superseded, 23 obsolete or doc-only, 4 dropped by D1, about 15 that still matter, collapsing into about 12 new commits plus 2 new ones (P-new-1 auto-update hard-off, P-new-2 the new `thedotmack` call sites inside the #12 rewrite).

### Decisions needed

- **D1** Drop the orphan-recovery scan (recommended) vs rewrite it against the live-only contract (large; fights upstream's `committed_observation_tool_uses` semantics).
- **D2** Auto-update: hard gate in code (recommended) vs settings only.
- **D3** Keep the 64 MiB cache_size only if G5 shows a gain without the orphan scan.
- **D4** Skills via `CLAUDE_MEM_SKILLS_DISABLED` (recommended) vs keep deleting files.
- **D5** `CLAUDE_MEM_WORK_VIEW_AUTO_REFRESH`: recommended `false`; the default `true` runs owner-goals/request-progress agents on the provider subscription (cost UNVERIFIED).
- **D6** `CLAUDE_MEM_LOG_RETENTION_DAYS`: the default 30 would delete about 150 of the 184 daily logs (back to 2026-05-08) 5 minutes after first start.
- **D7** `CLAUDE_MEM_MEDIA_CAPTURE_ENABLED` and `CLAUDE_MEM_DELIVERABLES_ENABLED`: both default `true` and grow the data dir.
- **D8** Version label: recommended `16.1.7` (local build), so `claude plugin update` sees a change.

## 3. Strategy: fresh branch from v16.1.6, not a rebase

A rebase (`git rebase --onto v16.1.6 0e7de4ee4 pinned`) replays 53 non-merge commits:
- The 10 version/rebuild commits conflict on `plugin/` artifacts every time.
- 11 commits must be skipped by hand, because 4 aren't patch-id identical.
- Conflicts stack in `worker-service.ts` (57 upstream commits), `SettingsDefaultsManager.ts` (58), `package.json` (67) and `marketplace.json` (54).
- The orphan scan stays unless dropped by hand.

**Recommendation: fresh branch `pinned-v16` from tag `v16.1.6`, then cherry-pick or re-implement the ~15 patches that matter**, squashing related ones (#46+#50+#53, #42+#52, #43+#51), with one artifact rebuild at the end. Reasons:
- Under a third of the commits carry forward.
- Every remaining patch touches files upstream rewrote, so a rebase gains no automation.
- The result is a short series that future upgrades can list with `git log v16.1.6..pinned`.
- Basing on the tag means the deployed version matches a published release.

Old history stays reachable through the tags `local-15.0.8` and `local-15.0.9`.

```mermaid
flowchart LR
  B["v15.0.1<br/>0e7de4ee4"] --> P["pinned 15.0.9<br/>0cabeb6f7<br/>(deployed)"]
  P -. "tag local-15.0.8 / local-15.0.9<br/>(rollback point)" .-> T[("tags on fork")]
  B --> U["upstream v16.1.6<br/>ed2c04110"]
  U --> S["pinned-v16 (staging, not deployed)<br/>~12 local commits"]
  S --> G{"Verification gate<br/>G1-G6"}
  G -- pass --> D["push pinned-v16:pinned<br/>--force-with-lease<br/>(deploys via vivek-claude-mem)"]
  G -- fail --> S
  D -- "regression" --> R["rollback: push local-15.0.9:pinned<br/>+ restore DB backup"]
  U -. "2 later commits (iMessage)<br/>excluded" .-> M["upstream/main 372dbab0b"]
```

## 4. Ordered steps

All commands in Git Bash from `C:/workspace/claude-mem-pinned` unless noted.

### Step 0: preflight and rollback anchors (no deploy)

```bash
git status --short                       # must be empty
git rev-parse pinned fork/pinned         # both 0cabeb6f7...; stop if fork/pinned moved
git ls-remote --symref fork HEAD         # confirm the fork default branch is refs/heads/pinned (UNVERIFIED until run)
git tag -a local-15.0.8 f8e86f0e1 -m "deployed fork 15.0.8"
git tag -a local-15.0.9 0cabeb6f7 -m "deployed fork 15.0.9 (last 15.x)"
git push fork local-15.0.8 local-15.0.9  # tags only
```

### Step 1: staging branch and baseline worktree

```bash
git switch -c pinned-v16 v16.1.6
git worktree add C:/workspace/claude-mem-pinned/.claude/worktrees/v16-base v16.1.6
(cd C:/workspace/claude-mem-pinned/.claude/worktrees/v16-base && bun install && npm run build)
```

Use a real `bun install` in the baseline worktree, not a node_modules junction: on 2026-11-26 a `git worktree remove --force` followed a junction and emptied the main `node_modules`. If a junction is used anyway, delete it with `[IO.Directory]::Delete()` before removing the worktree.

### Step 2: patch series on `pinned-v16`, in this order

Use `cherry-pick -x` for clean picks, and `cherry-pick -n A B ...` then `git commit -C <first>` for squashes and rewrites (keeps third-party authors such as 197e397e3). After each commit, run `npx tsc --noEmit` and that patch's tests.

| Order | New commit | How |
|---|---|---|
| P1 | `local: telemetry default OFF` | `git cherry-pick -x 72c28452b` |
| P2 | `local: auto-update never runs on the fork build` (new, D2) | In `src/services/auto-update/auto-update-check.ts` `readAutoUpdateSwitches` (~line 835), return `off({decision:'disabled', reason:'fork build (vivek-claude-mem): auto-update disabled'})` first; set the `CLAUDE_MEM_AUTO_UPDATE` default to `'false'` (`SettingsDefaultsManager.ts:887`); add `tests/local/auto-update-off.test.ts` |
| P3 | `local: marketplace name vivek-claude-mem via one constant` | Restore with `git show 9216dbc10:src/shared/marketplace.ts > src/shared/marketplace.ts` (and its test). Port every path/key site from `git grep -n thedotmack -- src scripts plugin/scripts/bun-runner.js` (43 files). Exclude GitHub URLs, docs strings, `useGitHubStars`, and the auto-update constants (leave `thedotmack` there so the updater can never match the vivek install). Set `.claude-plugin/marketplace.json` name to `vivek-claude-mem`, keeping upstream's plugin list (`cmem-pro` with `renames`). |
| P4 | `local: UserPromptSubmit session-init async` | `git cherry-pick -n d1c571ad6`; `async: true` in the `scripts/build-hooks.js` manifest (~line 263); regenerate hooks; fix `tests/infrastructure/plugin-distribution.test.ts` |
| P5 | `local: context-read DB path via workerData; data-dir env by computed key` | `git cherry-pick -n 449d5a998`; move the `readEnv()` change into `src/shared/data-dir.ts` |
| P6 | `fix(shared): reap descendants on the Windows tree-kill path` | `git cherry-pick -n 197e397e3`; merge with `handleTaskkillFailure` (snapshot descendants, taskkill, reap the union, classify failure by liveness) |
| P7 | `local: isolate the Bun transpiler cache for test runs` | `git cherry-pick -n 8b10c0325`; `scripts/bun-test.mjs` wraps `bun scripts/test-lanes.ts <lane>`; repoint `test`, `test:integration`, `test:all`; keep the `tests/preload.ts` guard |
| P8 | `local: CLAUDE_MEM_HIDE_PROMOS` | `git cherry-pick -x 8ed52b1b6`, then `git grep -n -i "pro trial\|cmem.ai\|teambrain\|upgrade" -- src/cli/handlers src/services/context` for new v16 promo lines |
| P9 | `local: CLAUDE_MEM_QUOTA_GUARD_OFF (setting + env)` | `git cherry-pick -n 83b25c3e1 5669cd992 d1ce5670f` |
| P10 | `perf(process-identity): native Windows probe, CIM re-check, worker-only install` | `git cherry-pick -n 48689d580 409552bc8 9ebfa8585`. Resolve `ChromaMcpManager.ts` and `process-registry.ts` as `startTokenMatchesStored(pid, stored, current)` = `isSameProcessStartToken(current, stored)` OR (win32 AND native token AND CIM re-read equals stored). Re-find the install point in `worker-service.ts main()`. Re-run the build guard: no `bun:ffi` in `mcp-server.cjs`. |
| P11 | `perf(http): skip static lookup for /api and /health` | `git cherry-pick -n 405b12ec7 bfcf48045`; keep the local-API-token guard first (`middleware.ts:43`) |
| P12 | `fix(worker-utils): port hint needs proof of an orphan; name a foreign owner` | `git cherry-pick -n 4b3933d93 0fa44ec5d`; resolve against b784dd7eb and 185c73349's `port-reclaim.ts` changes |
| P13 | `perf(sqlite): 64 MiB page cache` (D3) | `git cherry-pick -n 1144abf7b && git checkout HEAD -- src/services/sqlite/tool-uses.ts tests/worker/quota-orphan-recovery.test.ts` (drop the orphan-scan indexes) |
| P14 | `local: LOCAL-BUILD.md for v16.1.6` | `git checkout pinned -- LOCAL-BUILD.md`, rewrite the header, keep 15.x as history, add this series, settings and gate results |
| P15 | `local: version 16.1.7 (local build) + rebuild plugin artifacts` | Bump the files the upstream v16.1.6 bump touched (`git show --name-only --format= v16.1.6`, now also `.grok-plugin`, `openclaw/openclaw.plugin.json`, `plugin/.devin-plugin`); `bun install && npm run build` |

Not carried: #1 (replaced by a setting), the orphan scan #18/#19/#55 and its indexes (D1), #33, #44, and everything already upstream.

### Step 3 (optional): back up the staging branch

```bash
git push fork pinned-v16      # after step 0 confirmed the default branch is 'pinned'; does not deploy
```

### Step 4: run gate G1-G6 (section 6) against `pinned-v16`

### Step 5: cutover (only after the gate passes)

```powershell
# 5.1 close all Claude Code sessions, then stop the worker
curl.exe -s -X POST http://127.0.0.1:37782/api/admin/shutdown
Get-NetTCPConnection -LocalPort 37782 -State Listen -ErrorAction SilentlyContinue   # expect nothing

# 5.2 backups
$b = "C:\Users\ansiv\.claude-mem\backups\pre-v16-<date>"; New-Item -ItemType Directory $b
python -I -c "import sqlite3;s=sqlite3.connect('file:C:/Users/ansiv/.claude-mem/claude-mem.db?mode=ro',uri=True);d=sqlite3.connect(r'$b\claude-mem.db');s.backup(d);d.close()"
Copy-Item C:\Users\ansiv\.claude-mem\settings.json $b\
Copy-Item -Recurse C:\Users\ansiv\.claude\plugins\cache\vivek-claude-mem\claude-mem\15.0.9 $b\plugin-cache-15.0.9   # v16's cache prune may delete it
Copy-Item -Recurse C:\Users\ansiv\.claude-mem\logs $b\logs                                                          # if D6 keeps 30-day retention
python -I -c "import sqlite3;print(sqlite3.connect(r'$b\claude-mem.db').execute('pragma quick_check').fetchone())"  # expect ('ok',)
```

**5.3** Add these keys to `~/.claude-mem/settings.json`. This is the D2/D4/D5/D6 choice; review it before applying.

```json
"CLAUDE_MEM_AUTO_UPDATE": "false",
"CLAUDE_MEM_SKILLS_DISABLED": "agent-cost-report,babysit,backup-setup,build,build-and-release,ccs-align,childhood,cloud-sync,design-is,do,handoff,make-plan,oh-my-issues,pathfinder,release,screenpipe,standup,timeline-report,version-bump,weekly-digests,what-the,wowerpoint",
"CLAUDE_MEM_WORK_VIEW_AUTO_REFRESH": "false",
"CLAUDE_MEM_LOG_RETENTION_DAYS": "0"
```

Dead keys you can remove: `CLAUDE_MEM_CONTEXT_SHOW_SAVINGS_AMOUNT`, `CLAUDE_MEM_CONTEXT_SHOW_SAVINGS_PERCENT` (removed upstream in 3726bd9e8), `CLAUDE_MEM_OPENROUTER_MAX_CONTEXT_MESSAGES`, `CLAUDE_MEM_OPENROUTER_MAX_TOKENS` (already unused in 15.0.1).

**5.4 (D1 = drop)** With the worker stopped, drop the orphan-scan indexes. This also shrinks the v75 rebuild; upstream re-creates `idx_tool_uses_observation_id` (`tool-uses.ts:217`).

```bash
bun -e "const {Database}=require('bun:sqlite');const d=new Database('C:/Users/ansiv/.claude-mem/claude-mem.db');d.run('DROP INDEX IF EXISTS idx_tool_uses_obs_cover');d.run('DROP INDEX IF EXISTS idx_tool_uses_session_linked');d.close()"
```

**5.5 Pre-migrate offline,** so the v68/v75 work doesn't run under hook timeouts. With no sessions open:

```bash
cd C:/workspace/claude-mem-pinned   # pinned-v16, built
BUN_RUNTIME_TRANSPILER_CACHE_PATH="$(mktemp -d)" CLAUDE_MEM_CHROMA_ENABLED=false bun plugin/scripts/worker-service.cjs start
# poll http://127.0.0.1:37782/api/health until "initialized":true; note elapsed time and migration log lines
curl -s -X POST http://127.0.0.1:37782/api/admin/shutdown
```

**5.6 Publish:**

```bash
git push fork pinned-v16:pinned --force-with-lease=pinned:0cabeb6f7c9fc35d01f5bc8738d07036f3e42505
git switch pinned && git reset --hard pinned-v16
```

**5.7 Install:** run `claude plugin marketplace update vivek-claude-mem` then `claude plugin update claude-mem@vivek-claude-mem`, and open a new session. `/api/health` should show `version 16.1.7` and a `workerPath` under `...\vivek-claude-mem\claude-mem\16.1.7`.

**5.8 Watch for 24 h:**
- Health latency.
- ERROR lines in `logs/claude-mem-*.log`.
- Observations still growing.
- No `auto-update-*.log` and no `~/.claude-mem/auto-update-installer/`.

## 5. Risks

### 5.1 Schema migrations on the live 1.5 GB DB (67 to 75; `LATEST_SCHEMA_VERSION = 75`, `connection.ts:19`)

| Version | Source | What it does | Cost on the live DB |
|---|---|---|---|
| v68 | `SessionStore.ensureObservationFileIndex` (31acb2413, #4979) | Creates `observation_files(path, observation_id)` and fills it with one `INSERT ... SELECT json_each(files_read) UNION json_each(files_modified)` over all observations; IMMEDIATE transaction | Reads every observation (~378 MB table). Estimate 5-30 s, UNVERIFIED; measure in G3 |
| v69-v72 | `media.ts ensureMediaSchema` (9d9acd929, #4341+) | New empty media tables and indexes; recreates delete triggers on `observations` and `sdk_sessions` | Negligible |
| v73 | `ensureCommittedToolUsesTable` (df3515a52, #5321) | New `committed_observation_tool_uses`, `deleted_content_sessions`, `deleted_memory_sessions` | Negligible |
| v74 | `ensureDeletedSessionCutoffTriggers` (2d8c08c18, #5463) | BEFORE INSERT/UPDATE triggers on `sdk_sessions` and `tool_uses` | Negligible; adds a small EXISTS check per tool_uses write |
| v75 | `createToolUsesSchema` (ceaf22745, #5742) | **Full rebuild of `tool_uses`**: new table with `UNIQUE(platform_source, content_session_id, tool_use_id)`, `INSERT ... SELECT *`, drop, rename, re-create every index and trigger; one IMMEDIATE transaction. **Will run** (the live table has the old constraint). | ~794 MB copied plus ~9-11 index rebuilds over 131,638 rows. WAL grows to about the new table size before checkpoint. With `auto_vacuum=0` the old table becomes freelist and the file won't shrink (expect ~1.6-2.4 GB until an optional VACUUM). Estimate 20-90 s, UNVERIFIED; measure in G3 |
| (unversioned) | `ensureDeliverablesTable`, `ensureSessionCatalogRecencyIndex`, `ensureNativePromptIdentity` | `CREATE ... IF NOT EXISTS` | Small |

Related risks:
- **Hook timeouts during migration.** `UNRESPONSIVE_WORKER_WEDGED_AFTER_MS = 30_000` (`worker-utils.ts:1153`). A hook that decides the worker is wedged mid-v75 kills it, the transaction rolls back, and the next start repeats the rebuild (UNVERIFIED). Mitigation: step 5.5.
- **One-way door.** v16 stamps `user_version = 75`. The 15.x binary (`LATEST_SCHEMA_VERSION = 67`, `SchemaNewerThanBinaryError`) refuses to open the migrated DB, so rollback requires the DB backup.
- The fork's covering indexes count as dependents, so v75 re-creates them unless step 5.4 drops them first.

### 5.2 Settings keys

- **Removed upstream:**
  - `CLAUDE_MEM_CONTEXT_SHOW_SAVINGS_AMOUNT` and `CLAUDE_MEM_CONTEXT_SHOW_SAVINGS_PERCENT` (3726bd9e8). Both are in the live settings.json and will be ignored.
  - `CLAUDE_MEM_TV_TOKEN` (not in the live file).
- **Renamed:** none among the live keys.
- **New defaults that change behaviour:**
  - `CLAUDE_MEM_AUTO_UPDATE='true'`
  - `CLAUDE_MEM_WORK_VIEW_AUTO_REFRESH='true'` (10-minute check; runs agents when due)
  - `CLAUDE_MEM_LOG_RETENTION_DAYS='30'`
  - `CLAUDE_MEM_DELIVERABLES_ENABLED='true'`
  - `CLAUDE_MEM_MEDIA_CAPTURE_ENABLED='true'`
  - `CLAUDE_MEM_OBSERVER_ENABLED='true'`
  - `CLAUDE_MEM_SERVER_VECTOR_SEARCH='auto'`
- **New keys, off by default:** `CLAUDE_MEM_BACKUP_ENABLED`, `CLAUDE_MEM_LOCAL_API_TOKEN` (276d96c94), `CLAUDE_MEM_TOOL_USES_SEARCH_ENABLED`, `CLAUDE_MEM_AUTO_CLEAR_ENABLED`, `CLAUDE_MEM_LINE_ANCHORS_ENABLED`.
- **Fork-only keys:** `CLAUDE_MEM_QUOTA_GUARD_OFF` and `CLAUDE_MEM_HIDE_PROMOS` keep working only if P8 and P9 are carried.

### 5.3 hooks.json and marketplace name

- **Setup hook:** now wrapped in `/bin/sh -c '...'` and still scans `plugins/cache/thedotmack` (`hook-shell-template.ts:166,244,325,333`), so P3 must re-route it.
- **Other hook changes:**
  - The PreToolUse file-context matcher adds `^read_file$`.
  - New async **SubagentStop** hook.
  - New `plugin/hooks/hooks-module.js` (a Claude Code mod; auto-clear off by default).
  - New `plugin/hooks.json` (Devin, hard-coded `marketplaces/thedotmack`) and `codex-no-bundled-hooks.json`.
  - Session-init is still sync upstream, so P4 still applies.
- **Marketplace manifest:** upstream `marketplace.json` renamed `claude-mem-cowork` to `cmem-pro` and adds `"renames"`. Whether Claude Code honours `renames` is UNVERIFIED.
- **Rename coverage:** any `thedotmack` path P3 misses falls back silently, the same failure as 21a2cd990, where the MCP server kept starting the old worker. G2 lists every remaining match.

### 5.4 16.0.0 setup and import flow (3d1aa47ec, 82d3602e2)

- The browser setup and Mem0/Supermemory import run from `npx claude-mem install`, not the plugin update path.
- SessionStart shows "Setup is waiting..." only when `setup-state.json` has `status === 'pending'` with an `install` record (`setup-install.ts:72`). A missing file doesn't interrupt sessions (`cli/handlers/context.ts:502-508`); re-check in G3.
- `BROWSER=where.exe` in `~/.claude/settings.json` already neutralises browser launches.
- Setup telemetry goes through `resolveTelemetryConsent`, so P1 covers it.

### 5.5 Self-update vs the fork marketplace (53cadcd44, upstream v15.14.0)

**What it does:**
- Runs about 5 minutes after worker start, then hourly.
- Reads `releases/promoted-release.json` from thedotmack/claude-mem main (`auto-update-check.ts:54`).
- If allowed, runs `npx --yes --package=claude-mem@<version> claude-mem update`. That installs **upstream** under the `thedotmack` marketplace and registers `claude-mem@thedotmack`, a second un-patched plugin and worker beside the fork.
- Can rewrite `known_marketplaces.json` `thedotmack.autoUpdate`.

**Why it would currently stay off, and why that's fragile:** today it would be disabled only because `claude-mem@thedotmack` isn't registered in `installed_plugins.json`. P3 routes `claude-code-plugin-paths.ts` (used by that check) through the constant, so after P3 the updater could treat the vivek registration as its own.

**Mitigation:**
- P2 hard gate in code.
- `CLAUDE_MEM_AUTO_UPDATE=false`.
- P3 leaves the auto-update constants as `thedotmack`.
- G3 checks that the logged AUTO_UPDATE decision is `disabled`.

### 5.6 Data-dir layout

- `resolveDataDir` moved to `src/shared/data-dir.ts` with the same order: env, then `settings.json` `CLAUDE_MEM_DATA_DIR`, then `~/.claude-mem`.
- **New paths v16 may create under the data dir:**
  - `backups/auto/` (opt-in)
  - `work-view/`
  - `deliverables/<project>/` (D7)
  - `auto-update-installer/` and `logs/auto-update-*.log` (only if the updater runs)
  - `setup-state.json` and `intent-install.json`
  - `imessage-observer/` and `messages-from-claude-mem/`
  - `worker-*-recycle.json` and `worker-unresponsive.json`
  - media directories (location UNVERIFIED)
  - `.claude-mem-disabled-skills/` inside the plugin dir
- **Log retention:** deletes daily logs older than N days (`worker-service.ts:635`, default 30, D6).
- **Plugin cache prune:** `pruneSupersededPluginCache` (`worker-service.ts:716`) will apply to `cache/vivek-claude-mem/claude-mem` after P3 and may delete older version dirs. That's why step 5.2 copies the cache.
- **Ignored fork leftovers:** `orphan-replay-markers.json`, `CAPTURE_BROKEN` and `reclaim-handoff.json` are harmless.

### 5.7 Other risks

- **Live-only contract (a9f5acd1d):** work buffered during a provider rejection or quota stop is discarded, not replayed. With `QUOTA_GUARD_OFF=1`, only real provider rejections stop capture, so exposure is small. It's still a behaviour change from 15.0.9 (D1).
- **Local API token (276d96c94):** off unless set. If it's ever set, P11 must stay behind the token guard. `~/.claude-mem/claude-mem-guard.ps1` probes `/health`, which stays open.
- **More SQLite connections in v16** (context-read, search-read, work-view-read workers): with P13, each can grow to a 64 MiB page cache. Measure the worker's working set in G4/G5 (UNVERIFIED).
- **Chroma remote mode:** not tested on v16; G3 runs with Chroma off.

## 6. Verification gate (all must pass before step 5)

**G1: tests vs the base failure set.**
- Run identical commands in the v16-base worktree and on `pinned-v16`: `npm test` (fast lane) and `npm run test:integration`.
- Isolate each run: scratch `HOME`/`USERPROFILE`/`CLAUDE_CONFIG_DIR`/`CLAUDE_MEM_DATA_DIR`, `CLAUDE_MEM_WORKER_PORT=37798`, fresh `BUN_RUNTIME_TRANSPILER_CACHE_PATH`.
- Pass when:
  - The failing-test names on `pinned-v16`, minus the baseline's, are empty. Exception: `EBUSY` temp-cleanup failures, re-run serially and documented.
  - All `tests/local/*`, `tests/shared/marketplace.test.ts`, the P6/P10/P11/P12 tests and `writer-check-busy-timeout` pass.
  - After the run, `Get-CimInstance Win32_Process | ? CommandLine -like '*claude-mem-pinned*worker-service*'` shows **0** leftover daemons (confirms dropping #44).

**G2: build and rename.**
- `npm run build` succeeds, including the `bun:ffi` guard on `mcp-server.cjs`.
- `git grep -n thedotmack -- src plugin/hooks plugin/.mcp.json plugin/hooks.json` shows only the legacy fallback list, GitHub URLs/docs and the auto-update constants. Every remaining hit is listed in LOCAL-BUILD.md.

**G3: functional test on a `VACUUM INTO` copy.**
- Scratch data dir, port 37799, `CLAUDE_MEM_CHROMA_ENABLED=false`, scratch config dirs, fresh transpiler cache.
- Copy with `bun -e "...VACUUM INTO..."` from a read-only handle; this worked on 2026-11-26 (6.2 s for 1.5 GB). Record row counts first.
- Start `bun plugin/scripts/worker-service.cjs start`. Record time to `initialized:true` and the v68/v75 durations.
- **Schema pass when:**
  - `schema_versions` max = 75 and `user_version` = 75.
  - `quick_check` = ok.
  - Counts of observations, tool_uses, sdk_sessions, user_prompts and session_summaries are identical before and after.
  - `tool_uses` has `UNIQUE(platform_source, content_session_id, tool_use_id)`.
  - `observation_files` has more than 0 rows.
- **Endpoints, each must return 200:**
  - `/api/context/inject?projects=laptop_lenovo` and `?projects=MetaBots`, with no "Setup is waiting" and no promo lines.
  - `/api/search?query=worker%20port`, then `POST /api/observations/batch`.
  - `POST /api/dumb-search` on MetaBots.
  - Five runs each of the `session-init` and `file-context` hooks: exit 0, timings recorded.
- **Auto-update:** the log shows decision `disabled` with the fork reason, and there's no `auto-update-installer/`.
- **Skill selection and rename:**
  - Set up a scratch `CLAUDE_CONFIG_DIR` with `plugins/cache/vivek-claude-mem/claude-mem/16.1.7` plus a decoy `thedotmack/claude-mem/99.0.0`.
  - The resolvers, launcher, `.mcp.json` and Setup hook all pick vivek.
  - `ensure-launcher` moves the 22 disabled skills and keeps the 4 runtime skills.
  - `enabledPlugins["claude-mem@vivek-claude-mem"]=false` makes the hooks exit silently.
- **Telemetry:** `explainTelemetryConsent(process.env, null)` returns `{enabled:false, source:'default'}`.

**G4: health latency.**
- Run 1,000 sequential in-process `fetch('http://127.0.0.1:37799/api/health')` calls timed with `performance.now()`. Don't use curl: on this machine it has about a 0.2 s process-start floor.
- Measure (a) idle and (b) under load: 6 concurrent keyword searches, a context-inject loop and a file-context hook loop.
- Pass: **p99 < 50 ms** and max < 250 ms in both. Record the worker's working set.
- Reference: 15.0.8 live measured p99 8 ms, max 353 ms over 958 PowerShell samples.

**G5: background I/O.**
- After 5 minutes of warm-up, sample `Win32_Process ReadTransferCount` at t=0 and t=15 min, idle.
- Pass: reads under 50 MB in 15 min. Reference: the pre-15.0.8 orphan scan read 232 MB per 60 s tick.
- Also pass: no periodic orphan scan in the log (D1), and `EXPLAIN QUERY PLAN` shows no `SCAN tool_uses` for any periodic v16 query seen in the log (My Work check, cache prune, auto-update check).
- D3: repeat G4/G5 with cache_size reverted; keep P13 only if p99 or I/O improves measurably.

**G6: pre-migration timing on the real file (step 5.5).** Pass: the worker reaches `initialized` with no recycle or kill in the log, and the counts match the backup.

**Rollback plan.**
- **Code:**
  - `git push fork local-15.0.9:refs/heads/pinned --force-with-lease=pinned:<v16 sha>`.
  - Then `claude plugin uninstall claude-mem@vivek-claude-mem` and `claude plugin install claude-mem@vivek-claude-mem`. Don't rely on `update` to downgrade (UNVERIFIED). Or restore `backups\pre-v16-*\plugin-cache-15.0.9`.
- **DB (mandatory, because of the schema-newer guard):**
  1. Stop the worker.
  2. Delete `claude-mem.db-wal` and `claude-mem.db-shm`.
  3. Copy `backups\pre-v16-*\claude-mem.db` over `claude-mem.db`.
  4. Restore `settings.json`.
- **Data loss:** data captured after cutover is lost unless exported first (`~/.claude-mem/export-mem.py`; schema-75 support UNVERIFIED).
- **Last-resort DBs:** `backups/auto-weekly-20261123-120001/claude-mem.db` (1,554.6 MB, quick_check ok) and `backups/pre-15.0.1-local/`.

## 7. Effort estimate

| Work | Hands-on |
|---|---|
| Steps 0-1 (tags, branch, baseline build) | 0.5 h |
| P3 marketplace constant across 43 files, tests, hook templates | 4-6 h |
| P10 native probe + CIM re-check composed with `isSameProcessStartToken` | 1.5-2 h |
| P12 port hint vs b784dd7eb / 185c73349 | 1-2 h |
| P2, P4-P7 | 3-4 h |
| P1, P8, P9, P11, P13-P15 | 1.5-2 h |
| G1 sweeps on baseline and branch (~1-1.5 h wall each) plus triage | 3-5 h |
| G2-G6 | 2-3 h |
| Cutover and rollback rehearsal on the copy | 1 h, plus a 24 h soak |
| **Total** | **~18-26 h hands-on (about 3 working days)**, plus the soak |

Biggest uncertainties: P3's hidden call sites, the v75 rebuild time on the real file, and the number of new Windows-only test failures to triage.

### Critical files

- `src/shared/marketplace.ts` (from 9216dbc10) and `src/shared/claude-code-plugin-paths.ts` (upstream)
- `src/services/auto-update/auto-update-check.ts` (P2 gate)
- `src/shared/process-identity.ts` and `src/shared/process-identity-native-windows.ts` (P10 vs 185c73349)
- `src/services/sqlite/tool-uses.ts` and `src/services/sqlite/SessionStore.ts` (v68/v75; D1 index cleanup)
- `LOCAL-BUILD.md`

## 8. Decisions (owner, 2026-11-28)

| # | Decision |
|---|---|
| D1 | Drop the orphan-recovery scan (#18, #19, #55) and its indexes; follow upstream's live-only observer. |
| D2 | Auto-update: code gate (P2) **and** `CLAUDE_MEM_AUTO_UPDATE=false`. |
| D3 | Carry the 64 MiB `cache_size` (P13), keep it only if G4/G5 show a measurable gain; record worker RSS. |
| D4 | Drop the skill-deletion patch; use `CLAUDE_MEM_SKILLS_DISABLED` with the 22 skills. |
| D5 | `CLAUDE_MEM_WORK_VIEW_AUTO_REFRESH=false`. |
| D6 | `CLAUDE_MEM_LOG_RETENTION_DAYS=0`: v16 must never delete logs. The owner keeps the full logs (tool inputs, queue/DB/observer lines) for future analysis; any trimming is a separate, owner-approved tool. Logs and the DB contain credentials copied from commands (found 2026-11-28); owner chose to leave them. |
| D7 | `CLAUDE_MEM_MEDIA_CAPTURE_ENABLED=false`, `CLAUDE_MEM_DELIVERABLES_ENABLED=false`. |
| D8 | Version label `16.1.7` (local build). |

Since this plan was written, `pinned` gained 15.0.10 (83956281d): `hasObservationsByProjects` (EXISTS), the by-file covering index `idx_observations_project_files` with the UNION ALL rewrite, and the projectReadKeys skip-scan. Add these to the inventory as still-needed patches: check whether upstream v16 has the same `getObservationsByFilePath`/`countObservationsByProjects` queries before porting.
