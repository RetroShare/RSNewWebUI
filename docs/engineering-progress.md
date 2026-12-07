# Product engineering audit and progress

## Current delivery plan

Split into stacked WebUI PRs: DOMPurify/security boundary → browser/page test
baseline → WebUI reliability/UX changes. Generic Core uploads remain a separate
libretroshare PR. See [the PR stack plan](pr-stack-plan.md) for scopes and gates.
No commits, staging, pushes or PR publication authorized. Existing changes stay
intact; proposed isolated stack tips have not yet been prepared or validated.

## Scope and status

Incremental hardening, not a framework rewrite. Mithril, feature folders, the
compact design system and npm-free packaging remain supported. This document
tracks verified work separately from the remaining product-wide programme.

Discovery covered the repository inventory, entry points, routing, shared UI,
storage, API/event infrastructure, build integrations and test tooling, with
targeted review of feature data, rendering and composer boundaries. This is not
a claim that every workflow or every source line has been validated.

## Existing architecture

- `app/main.js`: hash routes, authenticated shell, navigation and event wiring.
- Feature folders: Network, People, Chat, Mail, Files, Channels, Forums, Boards,
  Settings and Statistics. Resolver modules select routed feature views.
- `app/rswebui.js`: credentials, POST transport, event stream, identity cache,
  request diagnostics and general utilities. Both callbacks and promises are used.
- Feature state is mostly module-level objects. Some caches use login generations;
  others do not. Views sometimes trigger requests while rendering.
- Shared Mithril controls, dialogs, popovers and virtual lists already exist.
  SCSS uses semantic light/dark tokens; preserve these rather than redesigning.
- Shell/batch scripts concatenate CommonJS modules into one eagerly loaded bundle.
  qmake/CMake reuse the scripts. npm generates icons, embedded fonts and CSS.
- No TypeScript or runtime package manager. Mithril and jdenticon are vendored.

Critical workflows: login/reconnect/logout, direct/distant/lobby chat, mail
read/reply/draft/send/delete, file search/download/upload, group subscription and
publishing, identity/friend management and node settings.

## Prioritized findings (baseline)

The completed-work section records resolutions. Remaining findings are not
implied to be fixed by the foundation changes. Tooling severity and the bundle
description below incorporate the independent review's corrections.

| Priority | Finding / evidence | Controlled action |
| --- | --- | --- |
| Critical | Peer HTML reaches `m.trust` in Mail, Channels and Forums; reply/draft HTML reaches composer `innerHTML`. Event attributes, active markup and tracking resources are not filtered. | Add one reviewed sanitizer boundary, preserve basic formatting and embedded raster images, block automatic remote resources. Test in an actual browser. |
| High | Event XHR splits each progress chunk as a whole message; JSON split across packets is lost (`rswebui.js`). | Stateful stream framing with partial-frame tests. |
| High | Logout leaves `rs_passwd` in session storage; blocked storage can prevent app startup. | Safe credential storage access and removal on logout/expiry. |
| High | API callbacks from older login generations can update the next session's state. | Settle stale requests as explicit failures without delivering old bodies. |
| Medium | Five dependency audit findings: two high and three moderate, all development dependencies (baseline npm audit); not demonstrated browser exploits. | Apply compatible lockfile updates; rerun checks. |
| Medium | No default `npm test` or checked-in CI gate; 38 tests exist only behind separate scripts. | Aggregate tests and require test/lint/build in CI. |
| Medium | Large feature modules mix data access and rendering. Line counts alone do not establish a defect. | Extract at tested boundaries, not mass file moves. |
| Medium | Polling is route-predicate driven and may duplicate on remount; feature timers and caches have differing ownership. | Audit individual owners, add lifecycle tests before changing scheduler contracts. |
| Medium | API request timeout is opt-in, result handling varies, some callback exceptions are swallowed. | Preserve legacy result shape while making failures explicit; migrate callers incrementally. |
| Medium | Files resolver directly renders `sections[tab]`; invalid tabs have no fallback. | Explicit not-found/recovery coverage across all feature resolvers. |
| Medium | One synchronous eager JS bundle; embedded fonts are about 16% of raw CSS and roughly half its compressed contribution. No field CWV telemetry. | Record transfer-size baseline; measure browser journeys before splitting. |
| Medium | Raw contenteditable insertion/paste and old custom overlays need accessibility/security regression coverage. | Sanitize incoming draft/reply/paste/drop paths; migrate overlays separately. |
| Low | Duplicate byte/time formatting, magic values and long legacy comments. | Consolidate only alongside tested feature changes. |
| Low | qmake incremental dependencies list only a few JS files; Windows batch build lacks shell fail-fast parity. | Separate cross-platform packaging work with native runners. |

## Target architecture and conventions

- Keep current feature folders. Feature views compose shared controls; feature
  state/data modules own fetching and business rules. No new global store.
- Keep `rswebui` as the compatibility facade while extracting small, independently
  tested infrastructure modules. Existing endpoint names and API payloads stay.
- Treat peer content as untrusted even when Core is authenticated. Sanitize only
  at HTML boundaries; never use a regular expression as an HTML sanitizer.
- Component-local pending/error state; native disabled actions while pending;
  retryable reads. Do not automatically retry writes or deduplicate mutations.
- Use login generations for asynchronous ownership. Never deliver stale success
  payloads into another login. Storage failure must not break in-memory use.
- Tests use Node's existing runner. Browser fixtures are not live-Core validation.
- Do not add lazy loading until the npm-free build and route error/recovery paths
  have a migration plan. Do not replace Mithril or introduce a component framework.

## Baseline (2026-11-29)

- Clean working tree before work.
- `node --test make-src/*.test.js`: 38/38 pass.
- `npm run lint`: pass. `npm run build`: pass (Linux).
- `npm audit --omit=optional`: 5 findings (2 high, 3 moderate); no production
  dependencies affected at baseline.
- Built JS: 1,288,503 bytes / 358,076 gzip. CSS: 444,522 / 106,521 gzip.
  Gzip uses Python's default compression with timestamp zero, not server transfer.
- LCP/INP/CLS not measured against live Core. Targets remain 2.5s / 200ms / 0.1;
  bundle bytes or offline fixture timing do not establish those targets.

## Completed work

- Repository inventory and prioritized boundary audit; target architecture above.
- Added `rich_text.js`: one DOMPurify policy for Mail, Forums, Channels and the
  mail composer. Blocks executable markup, inline styles, clobbering attributes,
  embedded SVG and automatic external resources. Preserves semantic formatting,
  explicit links and embedded base64 raster images. Removed the duplicate forum
  HTML escaper; metadata is escaped before interpolation. Plain mail keeps line
  breaks and literal comparison characters.
- Pinned DOMPurify 3.5.0 rather than maintaining a home-grown sanitizer. npm
  regenerates the checked-in minified runtime with upstream notices and MPL
  license/source links. Shell, batch,
  qmake and CMake can still package without npm; no runtime CDN requests.
  Source: <https://github.com/cure53/DOMPurify/tree/3.5.0>.
- `RichText` caches only its mounted component's current source. A unit test
  verifies one sanitization across 1,000 unchanged redraws, then invalidation on
  edits. No global cache retaining message bodies.
- Added partial-frame-safe event decoding, including CRLF/multiline data and
  heartbeat comments. Stream rotation waits for a frame boundary. Oversized
  frames fail explicitly at 16 Mi UTF-16 code units, release the decoder buffer
  and reconnect rather than retaining an unbounded unfinished event.
- Added safe per-tab storage access. Logout/expiry clears saved credentials and
  shared identity/event caches, then reloads the login route to drop all loaded
  feature caches/listeners/timers. This deliberate authentication-boundary reload
  avoids an incomplete reset registry across legacy singleton stores. Unsaved
  in-memory work does not survive logout/expiry, as with the previous redirect.
  Stale transport responses no longer deliver old
  success bodies to callbacks or promise consumers. Timeouts preserve connection
  health, malformed responses settle once, and callback exceptions are logged.
- Login uses Mithril-owned pending/error state instead of nested `m.render`.
  Duplicate submission is blocked, fields are disabled while connecting, network
  failures are visible, and a 15-second handshake deadline enables manual retry.
  Removed forms cancel only their own stream; successful logins keep it alive.
  Password fields have a persistent accessible name. Legacy `Password` query
  parameters are removed from the displayed URL after reading them.
- Extracted cancellable background scheduling. Group/transfer components dispose
  their poll on removal. Promise-returning tasks settle before the next interval;
  login-generation changes stop further work. Existing non-promise child requests
  are not made cancellable by this scheduler.
- Files, Channels, Forums and Boards show a shared recovery page for invalid
  section names, including inherited object keys. Settings retain their Network
  fallback without rendering inherited properties.
- Added default unit/component test command, built-bundle browser checks,
  reproducible size reporting and CI gates for tests/lint/build/browser/generated
  drift. Updated compatible development dependencies; npm audit now reports zero.

## Foundation verification results (before workflow fixes)

- Clean `npm ci`: pass; audit reports zero known dependency vulnerabilities.
- `npm test`: 66/66 unit/component tests pass (baseline: 38).
- `npm run lint`, `npm run build`, `git diff --check`: pass.
- `npm run test:browser`: eight browser scenarios plus their parent test pass
  (9/9 Node test results). Uses installed headless Chromium, not live Core.
- Chromium fixtures cover real Mail/Forums/Channels reader components, composer
  quote/paste security, HTML parser mutation payloads, remote-resource blocking,
  plaintext mail, login pending/auth/error behavior and invalid-section recovery.
- Light/dark and 320/1280-wide checks cover rich-content containers, all three
  readers, invalid-section pages and login. They are not an exhaustive visual
  review, WCAG conformance claim, Safari check or physical mobile-device test.
- npm-free shell packaging passed; JS/CSS/HTML/license matched npm output exactly.
- No authenticated RetroShare Core, Windows runner or field CWV validation used.

### Bundle measurement after the foundation tranche

| Artifact | Before raw / gzip | After raw / gzip |
| --- | --- | --- |
| JS | 1,288,503 / 358,076 | 1,326,799 / 372,447 |
| CSS | 444,522 / 106,521 | 445,162 / 106,635 |

Bytes, gzip level 9. `npm run size` makes this reproducible for later changes.
The extra 14,371 compressed JS bytes are the explicit cost of the sanitizer and
hardening, not a claimed bundle-size optimization. No lazy-loading or CWV
improvement is claimed. Background-task tests verify completion-aware scheduling
and cancellation; rich-text tests verify 1 sanitizer call per 1,000 unchanged
renders, rather than reparsing the same body on every redraw.

## Phase status

| Phase | Status |
| --- | --- |
| Discovery | Repository inventory and boundary audit completed; deeper feature audit remains |
| Architecture | Target and compatibility boundaries documented; no framework migration |
| Foundation | Security, session/event, scheduler and CI tranche implemented |
| Feature refactoring | Login, rich-content readers/composer, polling ownership and section recovery improved; broader work remains |
| Optimization | Bundle baseline and sanitizer-cache regression established; real-node profiling remains |
| Validation | Targeted automated coverage added; live-Core and broader cross-browser journeys remain |

## Outstanding work after the foundation tranche

- Feature-by-feature refactoring and workflow tests, including destructive writes.
- Session storage holds current credentials for reconnect. Logout/expiry reloads
  after removing them, so legacy feature caches cannot cross a normal login
  boundary. Per-feature reset ownership could later replace this reload, but
  must include every listener, timer and singleton cache before doing so.
- Polling outside the five migrated group/transfer components, transfer request
  fan-out/completion, route recovery beyond section selection, forms, oversized
  feature modules, full keyboard/contrast audit and cross-browser checks.
- The transport still supports legacy callbacks and opt-in timeouts. No write
  retries were added. A component disposer stops future polls, not an in-flight
  Core operation. Backend validation and authorization remain required.
- HTML policy can remove legacy Qt styling. Preserve semantic formatting; validate
  real Qt-authored messages and file links against Core before release.
- Session storage still holds the current login secret to support reconnects.
  Use TLS or the documented SSH tunnel. Scrubbing a query parameter cannot remove
  it from server/proxy logs or a previously shared URL; avoid password-bearing URLs.
- Vendored Mithril/jdenticon review is separate from npm's dependency audit.
- Native Windows/qmake/CMake verification and live-Core end-to-end coverage.
- Field performance measurement on realistic nodes and slow connections.

No claim of enterprise readiness until the outstanding work has been validated.

## Verified workflow implementation checklist

Accepted scope from both reviews: correctness before file-size refactoring. No
new framework, global store, generic repository or speculative lazy loading.
The independent review is in the conversation; its reproduced failures below
are the implementation baseline. Existing uncommitted foundation work is kept.

Baseline: 66 unit/component tests, lint and Linux production build pass. Plain
JavaScript: no TypeScript/type-check command exists. Browser baseline uses local
Core fixtures, not a running Core. Recheck after each stage.

- [x] Mail: reject late reads; capture mutation targets; change local state only
  after acknowledgment; keep failed reads/actions recoverable.
- [x] Composer: prevent duplicate send/save, preserve failed work, remove fake
  file uploads and block lossy attached-draft edits/forwards. Real file delivery
  needs a verified Core contract; do not invent it. Keep embedded images/links.
- [x] Transfers: reconcile hash membership, preserve last good data on failure,
  await child requests, coalesce overlapping refreshes, report writes honestly.
- [x] Recipient selection: shared feature component for To/Cc/Bcc, explicit
  labels, native keyboard-operable options/removal, no pointer-only controls.
- [x] Accessibility: theme-safe nickname colors and shared native history dialog.
- [x] Validation: regressions for failures/races, real entry/router fixture smoke,
  light/dark narrow/wide checks, lint/build/size; record live-Core limitations.

Dependencies: regression fixtures and feature API contracts first; read/mutation
ownership before composer cleanup; transfer data completion before polling
measurements; shared control changes before responsive/browser validation.

### Implemented boundaries and decisions

- `mail/mail_api.js`: feature API acknowledgment rules, validated reads and
  ordered deletion. An HTTP failure moving to trash stops deletion; a false
  application result may mean the message is already in trash, so deletion can
  proceed after an HTTP 200. No automatic mutation retries.
- `mail/mail_util.js`: read-version/active guards and retryable read failures;
  mutation targets captured at dispatch/confirmation; flags update after Core
  acknowledgment across reader, cards and table. Table stars are real buttons.
  The production parent already keyed readers by message ID; the additional
  version guard also protects unkeyed reuse and late identity callbacks.
- `mail/composer_data.js`: pure recipient resolution, limit/deduplication and
  draft payload construction; unit tested without a DOM. `mail_compose.js`
  owns operation state, sanitization and editor selection. Unknown draft
  recipients, self-addresses and Bcc are retained instead of silently dropped.
- Removed the metadata-only local-file picker and unused attachment styles.
  Existing attached drafts/forwards are blocked with a desktop-app explanation.
  Embedded images remain supported and pending image reads block Send/Close.
  Failed sends/saves retain content. Failure cleaning up an old draft warns
  without undoing or misreporting the successful new save/send.
- `files/transfer_state.js`: shared transfer-data behavior only, not a generic
  repository. Hash-set reconciliation, response validation, byte-wrapper
  normalization, same-refresh coalescing and three file workers. Download-only
  metadata stays in `files_downloads.js`; upload presentation remains separate.
  Read requests have a 30-second deadline. Writes have no automatic retries.
- `files/files_util.js`: missing/delayed chunks cannot crash progress rendering;
  cancellation/control/strategy changes wait for acknowledgment. Strategy
  changes notify the owning download cache through an explicit callback.
- `mail/mail_recipients.js`: one feature control shared by To/Cc/Bcc, using the
  existing Popover. Native buttons, labeled fields, keyboard selection/removal,
  outside/Escape dismissal and viewport clamping. It mounts at most 200 choices
  and asks users to refine broader searches; filtering still uses all metadata.
- `people/people_history.js`: shared native Dialog replaces the custom overlay.
  `chat/chat_state.js`: deterministic nickname colors reuse six theme-safe inks.
  SCSS uses shared tokens; generated CSS is rebuilt with source changes.
- `mail/mail_resolver.js`: tag loading is explicit after authentication, not an
  API request during module import. Production-entry fixtures caught this gap.

### Verification during implementation

- Baseline and each major stage: unit tests, lint and Linux build passed.
- Latest unit run: 84 tests pass, including API acknowledgment, typed recipients,
  To/Cc/Bcc draft payloads, malformed transfer responses, equal-size hash swaps,
  failed/duplicate file writes and completion-aware metadata loading.
- Browser fixtures now reject unexpected API endpoints instead of returning
  generic success. The real production HTML/main/router is exercised separately
  from mounted component cases. Browser tests use a focused page and actual
  Chromium key events; these are not OS/mobile keyboard tests.
- Final browser run: 17 scenarios / 19 results pass, including photo insertion
  and delivery payloads, captured confirmation targets, actual touch choices,
  keyboard selection/removal and focus trapping/restoration. The fixtures check
  Basic authentication and reject unknown endpoints. No unexpected API calls,
  uncaught exceptions or workflow `console.error` calls were recorded.
- Light/dark checks cover 320/1280-wide recipients and populated transfers;
  history also passes a 320×350 viewport with a scrolling 100-message body and
  reachable controls. All six nickname inks meet 4.5:1 on their rendered surfaces.
- Final `npm test` (84), `npm run lint`, `npm run build`, `git diff --check`: pass.
  `npm audit`: zero known dependency findings. No type-check script exists.
  Generated CSS/icons/vendor outputs were rebuilt; no new dependencies added.
- Transfer concurrency measurement: a 20-file unit fixture peaks at three active
  file-detail requests. Simultaneous refresh calls share one promise/list read;
  pending chunk work keeps that refresh unsettled. No CWV improvement claimed.
- A separate same-fixture initial-load comparison of committed downloads code
  versus the new pipeline measured 62 → 61 reads and 60 → 3 peak outstanding
  request promises for 20 files. These are simulated API requests, not socket
  counts, server load measurements or browser timing improvements.

### Workflow tranche bundle measurement

| Artifact | Before raw / gzip | After raw / gzip |
| --- | --- | --- |
| JS | 1,326,799 / 372,447 | 1,333,112 / 375,023 |
| CSS | 445,162 / 106,635 | 443,176 / 106,391 |

Same Node gzip-level-9 tool before/after. New behavior costs 2,576 compressed JS
bytes; removing dead upload/dropdown styles saves 244 compressed CSS bytes.
No page-load, CWV or live-server throughput improvement is inferred from this.

## Native mail attachments follow-up

Supersedes the earlier decision to remove the file picker. Core source inspection
confirmed native attachments in `rsmail.h::sendMail` and draft `MessageInfo.files`;
the missing part was browser-to-node byte upload, not mail attachment support.

- Generic Core upload code is isolated in the **libretroshare** worktree
  `/tmp/opencode/libretroshare-file-upload`, branch `feat/jsonapi-file-upload`.
  It is intended for a separate Core PR, not inclusion in the WebUI PR. Original
  libretroshare user patches were not changed. Nothing committed or published.
- WebUI's restored paperclip uploads real binary chunks, waits for Core's hash
  and FileInfo acknowledgment, then sends native `attachments` / draft `files`.
  Upload progress uses acknowledged bytes. Errors retain the item with Retry and
  Remove; Send/Save cannot silently omit failed or unfinished attachments.
- Drafts and forwards with files are editable again. Their original metadata
  is retained without re-upload. Received downloads normalize 64-bit sizes and
  require acknowledgment. Ready metadata excludes private server paths.
- Queued uploads are sequential and each browser chunk is bounded to 256 KiB.
  Cancellation stops further chunks and discards staging after the current reply;
  unreachable cleanup expires in Core. Completed uploads are not deleted when a
  chip is removed, since another saved message may reference the same file.
- Completed files are shared by hash for 30 days and remain in the account's
  `uploads/` directory until manually removed. Keep Core online for recipients.
- Existing Core versions can still send/forward ready file references. Browser
  file selection needs the new Core upload API; a 404 shows an upgrade/retry error
  instead of claiming success. No fake filename-only attachment HTML is used.

Verification: native C++ upload/registration regression and changed Core unit
syntax checks pass. WebUI: 95 unit/component tests, 22 browser scenarios / 25
results, lint, build and diff checks pass. Protocol fixtures cover binary byte
equality, chunk sequencing, empty files, failed/duplicate mail handling,
cancellation, retry, draft/forward preservation and 20-item lists in light/dark
narrow/wide layouts. No unexpected fixture APIs or uncaught browser exceptions.
Built JS/CSS gzip sizes: 377,568 / 106,516 bytes; no CWV claims.
No complete Core rebuild, deployment or live peer-to-peer delivery claimed.

### Standalone license asset removal

Removed the standalone DOMPurify MPL text asset at the user's request. The
vendor generator no longer recreates or checks it; CI and README references
are updated. Upstream notices remain intact, with license/source links in the
generated module so they travel with npm-free distributions. This removes the
extra file, not DOMPurify's licensing obligations. No commits or stack changes.
Verification: 95 unit/component tests, lint, build and diff checks pass. The
removed asset is not recreated by the build. No UI/runtime behavior changed.

### Remaining limitations

- Actual browser-file delivery is intentionally unavailable, not simulated.
  Enabling it needs Core upload/file-reference/draft contracts and live delivery
  tests. Browser fixtures cannot prove compatibility with every Core version.
- Writes do not have a universal timeout: a missing reply must not trigger an
  automatic retry that could duplicate mail. Read polling is bounded, but an
  already-running refresh can finish its current queue after a screen unmounts.
- Unsaved composer content is protected on its close action, not on every route
  change or browser reload. No autosave behavior was invented.
- Chat event-message retention remains unbounded; the stream-frame limit is not
  a session-history retention policy. Define consumption/history behavior before
  adding a lossy cap. Broader feature audits and live-node profiling remain.
- No physical mobile device, Safari, Windows/qmake/CMake runner or live Core was
  used. No global WCAG conformance or enterprise-readiness claim.
