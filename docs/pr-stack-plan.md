# Proposed PR stack

Planning only. No staging, commits, pushes or PR creation authorized.
Keep all current working changes intact while preparing the split.

## Order and scope

| PR | Proposed branch | Base | Scope |
| --- | --- | --- | --- |
| 1. Sanitize untrusted HTML | `fix/sanitize-peer-html` | Agreed WebUI base | Pinned DOMPurify, generated runtime/license, vendor build/check step, shared rich-text policy and its Mail/Forums/Channels/composer integrations |
| 2. Browser test baseline | `test/webui-page-coverage` | PR 1 | Browser harness, explicit API fixtures, security tests, page/view smoke coverage, test commands and CI |
| 3. WebUI reliability and UX | `refactor/webui-reliability` | PR 2 | Accepted mail/session/event/transfer fixes, accessible controls/dialogs, attachment integration and regressions for these changes |

The local reference is `9b708eb` on `feat/design-system`. Confirm the intended
target base before extracting branches; do not assume upstream master/main or
rewrite the existing design-system PR.

## PR 1: security boundary only

- Include sanitizer configuration, metadata escaping and safe composer HTML
  insertion. Keep compact responsive content styles needed after inline styles
  are removed; regenerate CSS from this PR's source, not the final combined CSS.
- Keep existing routes, interactions and attachment controls. No recipient,
  polling, session, transfer or dialog refactors in this PR.
- Include only dependency/lockfile changes needed by DOMPurify. Other dependency
  upgrades are separate maintenance scope, not hidden in the sanitizer diff.
- Keep upstream notices and license/source links in the bundled module; no
  standalone license-text asset.
- Validate with existing tests, lint/build and focused local security checks.
  The checked-in browser infrastructure/security suite follows in PR 2 as requested.

## PR 2: tests against the PR 1 application

- Cover Login, Home, Network, People, Chat, Mail, Files, Channels, Forums, Boards,
  Statistics, each Settings section and Debug. Inventory actual resolver views
  so meaningful subpages/detail readers/composers are not missed.
- Minimum per-view checks: route entry, expected landmark/content, representative
  empty/populated fixtures, reachable primary controls, uncaught errors and
  unexpected API requests. Check light/dark and narrow/wide layouts.
- Add sanitizer regression payloads and real production-entry/router coverage.
  Fixtures must declare endpoint-specific responses; no catch-all success API.
- Tests must pass on PR 1 alone. Do not copy current workflow/attachment tests
  unchanged when they depend on PR 3 behavior or the new Core upload endpoints.
- Failing regressions for new fixes travel with PR 3. If page smoke tests expose
  an actual baseline blocker, report it and agree a prerequisite fix; do not
  skip tests, fake success responses or conceal errors to make PR 2 green.
- Browser fixtures are not live-Core or full peer-to-peer coverage. Record gaps
  and the route/view coverage matrix explicitly.

## PR 3: application changes

- Reuse the test harness from PR 2; add each behavior-specific regression with
  the corresponding fix. Existing tests must not be weakened.
- Keep sanitizer changes out of this diff except a separately justified fix.
- Shared files need hunk-level extraction: notably `mail_compose.js`,
  `mail_util.js`, `package.json`, the lockfile, styles and documentation.
- Regenerate tracked CSS/icons/vendor outputs from each isolated stack tip.
- Keep this PR free of generic Core upload implementation. WebUI upload code is
  a consumer and must retain explicit unsupported-Core error handling.

## Independent Core PR

The generic upload API remains a separate **libretroshare** change on
`feat/jsonapi-file-upload`, currently in `/tmp/opencode/libretroshare-file-upload`.
It is not a WebUI stack commit. The WebUI attachment integration depends on its
API becoming available. No Core PR has been published or deployed.

## Safe extraction and validation

1. Confirm the stack base and scopes.
2. Before moving any application hunks, make a recoverable snapshot of tracked
   diffs **and** relevant untracked source/assets outside the repository.
3. Prepare isolated patches/worktrees without clearing, stashing or overwriting
   the current workspace. A file-wide copy is not a safe split of shared files.
4. Validate each cumulative tip independently: locked install, appropriate tests,
   lint, build, generated-file drift and diff checks. PR 2 must not rely on PR 3.
5. Only after explicit approval, commit and publish the stack with each PR based
   on the preceding branch. Keep the Core PR independent and cross-link it.

The current combined checkout's passing test counts do not validate these
proposed isolated PRs. No split or page-by-page test expansion is claimed yet.
