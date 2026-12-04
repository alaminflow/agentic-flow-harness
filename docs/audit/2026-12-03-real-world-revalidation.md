# AFH Real-World Revalidation — building a production storefront

**Date:** 2026-12-03
**Method:** Use the released `afh` CLI exactly as a solo engineer would — `init → trust → intake →
auto --parallel 2 --land --commit → verify → report` — to build and land a full e-commerce site,
fixing the harness whenever it blocked or lied about the work.
**Target project:** `threadline` — a Next.js 15 / React 19 / TypeScript / SQLite clothing store,
13 tasks, 14 landed commits, 78 project tests, production build green.

Companion documents: [audit](./2026-12-03-harness-audit.md), [remediation](./2026-12-03-harness-remediation.md)

---

## 1. What was built

| Area | Delivered |
|---|---|
| Catalogue | 3 categories, 12 products, 78 size/colour variants with stock, multi-image galleries, badges, "new" flags |
| Shopping | Landing page, shop with category/size/colour/price/text filters + 4 sort modes + pagination, product detail with gallery/variant picker/stock states/related products/reviews |
| Cart & checkout | localStorage cart, server quote with coupons (`WELCOME10`, `THREAD25`), shipping tiers, 8.25% tax, validated shipping form, guest or signed-in checkout, atomic order + stock decrement |
| Accounts | Register/login/logout, scrypt password hashing, HMAC-signed session cookie, account order history |
| Admin | Role-guarded dashboard: revenue/orders/AOV metrics, low-stock inventory, inline price & stock editing, order status updates |
| Platform | Next.js App Router, route handlers, `node:sqlite`, zod validation, 78 node:test tests, JSON-LD, sitemap, robots, 404/loading/error boundaries, accessible forms, responsive CSS design system, favicon/OG image |

**Live evidence** (headless Chromium against `next start`):

- Browser E2E: **18/18** — home, filters, product, add-to-bag, checkout + coupon, confirmation, registration, account, admin dashboard, 404, sitemap, robots, zero console errors.
- API E2E: **27/27** — catalogue, quote/tax/coupon math, tampered-price rejection, guest checkout, stock decrement, auth, admin authorization (401/403), newsletter, validation errors.
- Screenshots: `.bench/screens/01-home.png` … `07-admin.png`, `08-afh-dashboard.png`.

## 2. Harness defects found while working (all fixed)

Every item below was reproduced with the real CLI and a real `agy` binary, then covered by a regression test.

### R1 — Headless `agy` silently denied every tool (P0)
`agy --mode accept-edits -p …` auto-denies `command(Bash)` and `read_file` in print mode. The
harness therefore could not run `npm install`, builds, tests or git; every coding task failed with
"`no output produced — a tool required the command permission`". **Fix:** the adapter passes a
per-session `--settings` allow-list (`command(*)`, `read_file(*)`) for non-review runs.
`--dangerously-skip-permissions` remains gated behind `agentPermissions: "skip"`.
Evidence: `afh quick "fix add()"` went from immediate failure to a completed, verified run.

### R2 — `afh land` blocked on the harness's own untracked files (P0)
The dirty-repo gate counted untracked paths, so `.afh/` and the `.gitignore` that `afh init` created
made the very next `afh land` fail ("has uncommitted changes"). **Fix:** ignore only `.afh/`-owned
untracked paths; still block every other tracked/untracked change; `afh init` no longer creates a
`.gitignore` when the repo has none. Tests: `m1`, `m4`.

### R3 — Next.js build rewrites tripped tamper detection (P0)
`next build` reformats `tsconfig.json` and adds `allowJs`; the harness classified this as
"verification config modified" and failed the run. **Fix:** parse JSONC and compare semantics —
strict-family flags and `include`/`exclude` are enforced; benign build-tool rewrites pass. The JSONC
parser is string-aware so glob patterns like `"**/*.tsx"` are not mistaken for comments.
Tests: `t5`.

### R4 — Secret-scanner false positives blocked landing (P1)
Test fixtures such as `password: 'strong-password-123'` and constant references such as
`password: DEFAULT_ADMIN_PASSWORD` were reported as leaked secrets, making `afh land` impossible.
**Fix:** generic-assignment findings are allow-listed for test paths, obvious placeholder values and
constant/env references; high-confidence shapes (AWS, GitHub, private keys, bearer tokens) are still
caught everywhere. Tests: `t13`.

### R5 — A land failure destroyed verified work (P0)
When `afh auto --land` could not land a completed, verified run, it marked the run **and** task
`failed`, losing the evidence and forcing a full re-run. **Fix:** keep task/run completed, emit a
`land.failed` event, stop the queue with `land_failed`, print the exact `afh land <runId>` command,
and exit non-zero. Observed live when a land was blocked by a concurrent uncommitted edit.

### R6 — Read-only review gate was unusable with real `agy` (P0)
`afh run --review` launched the reviewer with `--mode plan` but no allow-rule. The reviewer could not
run `git diff`/`Bash`, produced no `REVIEW_APPROVED`, and the task exhausted retries. **Fix:** review
sessions receive the same scoped allow-rule; `--mode plan` still blocks edits and the orchestrator
still fails closed on worktree mutation. Verified live: `afh resume <failed-review-run>` completed and
landed. Tests: `t6`, `m2`.

## 3. Known limitations observed (not fixed)

1. **Parallel stale-base integration:** `--parallel 2` verifies each task against the HEAD it started
   from. Two tasks that verify individually can conflict semantically after landing. Post-land
   verification (which ran automatically) caught this, exactly as designed; the queue stopped and
   reported undo hints. A future improvement is rebasing worktrees onto latest HEAD before verify.
2. **Untracked `.gitignore` in legacy repos:** a repo initialised before R2 may still carry an
   untracked `.gitignore`; commit it once and landing proceeds.
3. **Land report count** may include a build-tool rewrite that is later elided; cosmetic.
4. **Review cost:** `--review` adds one agent turn per task (no token/cost budget in this run —
   `cost_usd` is 0 because the free adapter reports no price).
5. **Sandbox note:** this environment's `$HOME` is read-only for the agent, so the test used a
   writable bench `HOME` (`AFH_HOME` + `HOME`). This is an environment constraint, not a harness bug.

## 4. Commands used (condensed)

```bash
# harness
cd /home/asf/Harness/AFH && npm test                       # 100/100 pass
# target repo
git init && afh init --name threadline && afh trust --path .
afh intake SPEC.md                                         # 12 tasks + dependency DAG
afh auto --parallel 2 --land --commit --limit 12           # continuous DAG build
afh doctor --fix                                            # after a killed queue
afh resume <runId>                                          # failed-run recovery
afh report <runId>                                          # verification evidence
afh land <runId> --commit                                   # recovery after R5
afh quick "…" --type refactor --review                      # read-only review gate
afh ui --port 4399                                          # local dashboard smoke test
```

## 5. Final state

- AFH: `tsc` clean, **100/100 tests green**, six production fixes with regression tests.
- Threadline: 14 landed task commits, 78 project tests, typecheck + build green, post-land
  verification "All 3 verification check(s) passed", browser and API E2E fully green.
- The site runs with `cd .bench/shop && npm run build && npm start` (port 3000 by default).

## 6. Follow-up round (2026-12-04): admin product creation

The user noticed the admin could not create products: the intake-decomposed admin task covered
metrics, inventory and order status only. Handled the same way as the rest of the project — one new
AFH task (`4e65a18f`), run by `agy`, verified (typecheck + 78 tests + build), then landed
(commit `62b5571`) with post-land verification green.

Delivered: `POST /api/admin/products` (401/403/400/409/201, draft support, transactional variant
creation) and an accessible "Add product" dialog in the admin dashboard. Verified through the real
UI (Playwright): button and dialog render, product is created, appears in the admin table and on the
storefront; duplicate slug → 409, invalid payload → 400, draft hidden from the public catalogue.
Test products created during verification were removed; the catalogue is back to 12 products.
Screenshots: `09-add-product-dialog.png`, `10-admin-products.png`, `11-shop-new-product.png`.
