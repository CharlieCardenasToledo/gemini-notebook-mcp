# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed

- `fresh_conversation` / `reset_session` failed against the current NotebookLM UI: "Clear chat history" moved from the chat options button to the notebook settings menu (`Configuración del cuaderno` / `Notebook settings`), and the confirmation dialog was missed because it animates in after a fixed 300 ms check and hidden dialogs also matched the confirm labels. The reset now opens the settings menu and polls for a visible confirm button by accessible name. Verified live on 2026-12-05.
- `answer_text` started with the "Thoughts" header of NotebookLM's collapsed reasoning panel unless `clean: true` was passed. The header is now dropped while the answer is read, for every caller; prose that merely contains the word is untouched. Verified live on 2026-12-05.
## [2.5.0] - 2026-12-05

Service hardening for unattended consumers (one Google account serving a
backend worker over Streamable HTTP).

### Added

- Shared `NotebookOperationCoordinator`: every browser tool runs in one FIFO queue per Google account across all MCP connections. Queued calls can be cancelled without running; the queue is bounded (`NOTEBOOKLM_MAX_QUEUED_OPERATIONS`, `QUEUE_FULL`).
- `ask_question` turn lifecycle: `not_submitted`, `submitted`, `answer_observed`, `citations_extracted`, `completed`. Results carry `turn_state`, `turn_id`, `answer_text` (without the AI marker or reminder) and `conversation_cleared`.
- `ask_question.fresh_conversation`: clears the notebook's chat history and verifies it is empty before asking.
- `get_readiness` tool and `GET /readyz` endpoint. Neither submits a question; `/readyz` never touches the browser.
- `service` tool profile, and `NOTEBOOKLM_ALLOWED_NOTEBOOKS` to restrict notebook-scoped tools to explicit library ids.
- Error codes `SUBMISSION_INDETERMINATE`, `QUEUE_FULL`, `TOOL_NOT_ALLOWED`, `NOTEBOOK_NOT_ALLOWED`.

### Changed

- A submitted question is never re-sent. On answer timeout the server first recovers the turn on the same page (`NOTEBOOKLM_ANSWER_RECOVERY_MS`, default 60 s); if that fails it reports `SUBMISSION_INDETERMINATE`, closes the session and marks the notebook so the next question starts from a cleared conversation. The fresh-session retry now applies only to transient browser failures before submission.
- Tool profiles are enforced at call time, not only in `tools/list`.
- `ask_question` failures always include `error_details` and `turn_state`.
- `reset_session` succeeds immediately when the conversation is already empty.
- CI, publish and registry-smoke workflows pin `ubuntu-24.04`: `ubuntu-latest` moved to Ubuntu 26.04, where Patchright 1.56 cannot install Chromium.

### Removed

- The per-connection `notebookQueues` in `ToolHandlers`, superseded by the shared coordinator.

## [2.4.1] - 2026-11-29

### Fixed

- Fixed `UI_CHANGED: sources.insertConfirm` (and the same failure in other dialog lookups) after NotebookLM was renamed Gemini Notebook. A hidden `emoji-keyboard__container` with `role="dialog"` now sits earlier in the DOM than the real Material modal, so `[role="dialog"]` + `.first()` resolved to the emoji picker and the Insert button was searched inside it. The dialog anchors are now scoped to `.cdk-overlay-container`.
- Source-type buttons in the add-source dialog moved from `.drop-zone-icon-button` to `.source-action-button`, and the website icon changed from `link` to `link_2` (shared with YouTube). Both layouts are matched.
- The Insert button is now `mdc-button--unelevated` (disabled until the field has text) instead of `mdc-button--raised`.
- The Studio Audio Overview card icon changed from `audio_magic_eraser` to `audio_spark`. Both are matched.

### Changed

- Selector registry version `2026.11.1`, verified live on 2026-11-29 against `notebook.google.com` (Spanish locale).
- The sources fixture now reproduces the emoji-picker decoy so the regression is covered by `tests/selectors.test.ts`.

### Notes

- Studio now offers slides, video overview, mind map, reports, flashcards, quiz and infographic besides audio, and the add-source dialog offers web search (Fast Research), Play Books, textbooks and Drive. These are not automated yet; `generate_artifact` still supports `audio_overview` only.

## [2.4.0] - 2026-10-15

### Added

- `ask_question` accepts `clean` (strips the "Thoughts" prefix, the closing invitation and emojis) and `max_length` (truncates the returned answer).
- `ask_question` responses include `notebook_id` and `notebook_name` when the notebook comes from the library or the active selection.

### Changed

- `ask_question` runs one question at a time per notebook; concurrent calls wait in a queue instead of blocking each other.
- A timed-out answer closes its session and is retried once with a fresh session. The final error reports open sessions and suggests `close_session`.
- Sessions with no messages are evicted after 120 s of inactivity.

## [2.3.11] - 2026-08-20

### Fixed

- Stopped a failed or timed-out `ask_question` call from refreshing session activity in its `finally` block, so a repeatedly failing session ages toward eviction instead of looking freshly used on every failure.
- Made session cleanup (`SessionManager`) evict a session immediately once its browser page is gone (crashed or torn down by a timeout), instead of waiting out the full `sessionTimeout` window. Previously, sessions that died mid-query during a retry storm counted against `maxSessions` for up to the full timeout, accumulating as "ghost sessions" that blocked new session creation.
- Re-checked for a stray dialog/overlay (promo, consent, share modal) every 10th poll while waiting for an answer, not only once before the call started. An overlay appearing mid-generation previously ran the poll loop out to the full timeout instead of being dismissed.

## [2.3.10] - 2026-08-10

### Fixed

- Publish a production-only npm shrinkwrap so application consumers can use `npm ci --omit=dev` without materializing development-only platform packages such as esbuild binaries for unrelated operating systems.

### Changed

- Preserve the full development shrinkwrap in the repository while generating and restoring the production shrinkwrap during package lifecycle hooks.
- Exercise the packaged MCP through `package-lock-only` and `npm ci --omit=dev` before browser provisioning.

## [2.3.9] - 2026-08-10

### Fixed

- Made `setup_auth` and `re_auth` honor their effective browser visibility options so `show_browser`, `browser_options.show`, and `browser_options.headless` now control whether the interactive authentication browser is visible or headless, while preserving the documented visible-by-default authentication flow.
- Made interactive authentication navigation honor request-scoped `browser_options.timeout_ms` instead of using a fixed 60-second navigation timeout.

### Changed

- Clarified the interactive authentication setup visibility parameter internally while preserving the exclusive persistent-browser lifecycle used by `setup_auth` and `re_auth`.

## [2.3.8] - 2026-08-10

### Fixed

- Hardened Streamable-HTTP numeric configuration parsing so `NOTEBOOKLM_HTTP_MAX_BODY_BYTES`, `NOTEBOOKLM_HTTP_MAX_SESSIONS`, `NOTEBOOKLM_PORT`, and `--port` accept only complete positive decimal integers instead of silently accepting partially numeric values.

### Changed

- Centralized positive-integer parsing in a shared utility and moved transport option parsing out of the executable entry point for deterministic testing.
- Removed the redundant legacy HTTP transport parser after the transport parsing logic was extracted to its dedicated module.

## [2.3.7] - 2026-08-10

### Fixed

- Kept notebook identity consistent when `update_notebook` changes a stored NotebookLM URL: the Google notebook ID now follows the normalized URL, duplicate Google identities are rejected, stale synchronization metadata is invalidated when the underlying notebook changes, and equivalent URL variants preserve valid sync metadata.

## [2.3.6] - 2026-08-10

### Fixed

- Hardened runtime limit parsing so malformed, unsafe, zero, negative, or unsupported timer values fall back safely instead of creating invalid session or timeout behavior.
- Serialized browser and session lifecycle mutations across inactive cleanup, explicit closes, notebook closes, global closes, account notebook listing, authentication setup, reauthentication, and destructive data cleanup.
- Preserved active sessions when the per-owner session limit is reached and revalidated inactivity after queued browser work before garbage-collecting sessions.
- Reserved Streamable-HTTP session slots during initialization so concurrent clients cannot exceed `NOTEBOOKLM_HTTP_MAX_SESSIONS`.
- Prevented duplicate cancellation/timeout interruption cleanup and preserved the original cancellation or timeout error when interruption cleanup itself fails.
- Avoided unnecessary NotebookLM navigation waits before the automatic-login credential flow.
- Kept `setup_auth` and `re_auth` exclusive for the complete persistent-profile authentication lifecycle.
- Propagated persistent Chrome context close failures so authentication and cleanup operations cannot continue while the browser profile may still be in use.
- Kept `cleanup_data` under the session mutation boundary for the entire preview and confirmed deletion operation.

### Changed

- Strengthened packaged-browser smoke coverage and CI checks for the published package layout and browser runtime.

## [2.3.5] - 2026-08-09

### Changed

- Published the MCP with `npm-shrinkwrap.json` so CLI installations use the dependency tree validated by the release instead of re-resolving compatible transitive dependency ranges.
- Added release and package-smoke checks that require the published shrinkwrap and verify the browser runtime against its locked Patchright version.
- Pinned `@modelcontextprotocol/sdk` to the latest v1 release, `1.30.0`, so the published MCP dependency contract does not float within the v1 range.

## [2.3.3] - 2026-07-31

### Added

- Added a GitHub Release workflow for tokenless npm trusted publishing through OIDC,
  with npm provenance and no long-lived `NPM_TOKEN` secret.
- Added release metadata validation for the package name, stable version, exact tag,
  public access, and GitHub repository identity, with regression coverage.
- Added clean-install verification of the published registry package, including MCP
  startup, runtime version, and tool discovery.

### Changed

- npm publication is now gated by the full project checks, browser-independent MCP
  preflight, local package smoke test, and membership of the release commit in the
  default branch.
- Re-running a release workflow now skips an already-published immutable version and
  verifies its remote tarball instead of attempting a duplicate publication.
- Registry propagation polling now treats an initially unavailable version as a
  retryable state under Bash `errexit` instead of terminating after the first query.

## [2.3.2] - 2026-07-31

### Added

- Added explicit `exact`, `accepted_unverified`, `ambiguous`, and `failed`
  correlation states to source-ingestion results.
- Added regression coverage for concurrent source additions, canonical YouTube URLs,
  normalized text titles, duplicate matches, and DOM-order-independent inventory
  differences.

### Changed

- `add_source` and `batch_add_sources` now return a source identity only when a new
  row matches the submitted canonical URL with a Google-exposed stable ID, or matches
  the requested text title exactly. Derived IDs are never promoted solely because a
  URL appeared after submission.
- A source-count increase still records an accepted submission, but never assigns the
  first new row to the current call merely because it appeared first. Ambiguous or
  metadata-poor outcomes tell clients not to retry automatically and to reconcile with
  `list_sources` instead.
- YouTube canonicalization now accepts only `youtube.com` and its real subdomains,
  rejecting lookalike hosts such as `notyoutube.com`.

## [2.3.1] - 2026-07-31

### Added

- Added a safe, read-only live smoke suite for authenticated NotebookLM account,
  source, Audio Overview, library-sync preview, and local artifact checks.
- Added a browser-independent live preflight to the Windows, macOS, and Linux CI
  matrix.
- Added anonymized coverage for the valid empty-account state on the NotebookLM home
  grid.

### Changed

- `mcp:test-live` is now non-mutating; the legacy chat test moved to
  `mcp:test-live:chat` and requires explicit mutation acknowledgement.
- Live diagnostics emit aggregate states only and redact URLs, paths, email addresses,
  and identifiers.
- Account notebook discovery now returns an empty list only after verifying the empty
  state; an unrecognized grid continues to return `UI_CHANGED`.

## [2.3.0] - 2026-07-31

### Added

- Added `list_sources`, `get_source`, and `get_source_status` with stable best-effort source IDs,
  inferred types, indexing states, visible URLs, and explicit `UI_CHANGED`
  behavior when the source panel cannot be verified.
- Added public YouTube ingestion and `batch_add_sources` for up to 25 URL,
  YouTube, or pasted-text sources in one notebook session.
- Added `import_account_notebook` and preview-first `sync_library`, including
  rename/source-count updates and non-destructive marking of notebooks that
  are no longer visible in the signed-in account.
- Added stable local notebook UUIDs, separate Google notebook IDs, and optional
  display slugs while retaining compatibility with existing library entries.
- Added the generic `generate_artifact`, `list_artifacts`,
  `get_artifact_status`, and `download_artifact` workflow for Audio Overviews,
  with atomically persisted job IDs and states that survive MCP reconnects.
- Added structured citation fields for source ID/name/type/URL, page, slide or
  timestamp location, excerpt, and extraction completeness while preserving
  the legacy citation fields.

### Changed

- Source creation now compares pre/post inventories and returns the detected
  source object when NotebookLM exposes enough information.
- Citation extraction retains every citation marker within one total budget;
  entries whose excerpts could not be opened are returned as partial instead
  of being silently omitted.
- Artifact jobs are shared by the server's configured Google profile rather
  than an ephemeral MCP transport, matching the documented single-user model.

### Deferred intentionally

- File and Drive pickers, source rename/remove/refresh, deletion of remote
  Studio artifacts, and Studio types other than `audio_overview` remain hidden
  until their browser controls and permission boundaries have verified
  fixtures. The generic contracts introduced here are ready for those types.
- A Gemini API/File Search backend remains a separate future integration; this
  release does not mix API answers with NotebookLM browser provenance.

## [2.2.0] - 2026-07-31

### Added

- Added a versioned selector registry with reusable verification helpers and
  anonymized English, Spanish, German, and Japanese DOM fixtures.
- Added request cancellation and total operation timeout boundaries across
  NotebookLM navigation, questions, citations, sources, audio, account listing,
  session reset, and interactive authentication.
- Added `CANCELLED` and consistent `UI_CHANGED` structured errors.
- Added `NOTEBOOKLM_HTTP_MAX_SESSIONS` with a default limit of 32 concurrent
  Streamable-HTTP transports.
- Added adversarial HTTP tests for authentication, Host validation, oversized
  bodies, unknown sessions, and connection limits.
- Added an installed-package MCP smoke test that initializes the compiled
  server and verifies `tools/list` plus the runtime version.

### Changed

- Centralized remaining chat, citation, source, Studio, and Google login
  selectors instead of duplicating them inside browser modules.
- Citation extraction now uses a single eight-second total budget rather than
  adding a complete timeout for every citation.
- Removed the unsafe Enter-key fallback when the Add Source confirmation
  control cannot be verified; the operation now returns `UI_CHANGED`.
- Browser recovery now covers initialization and authentication as well as the
  final page operation, with one bounded retry only for recoverable crashes.

### Compatibility

- MCP SDK remains on the current stable 1.x line (`1.30.0`). The npm registry
  did not expose a stable 2.x package during this release, so a major SDK
  migration was not fabricated or forced into the browser-hardening change.

## [2.1.3] - 2026-07-31

### Security

- Made `ask_question` metadata static so user-controlled notebook names,
  descriptions, topics, and use cases are never promoted into trusted MCP
  instructions.
- Restricted `cleanup_data` to `NOTEBOOKLM_DATA_DIR` and added an expiring,
  single-use preview token plus path-manifest verification before deletion.
- Replaced 32-bit browser session identifiers with UUIDs and isolated session
  lookup, listing, reset, and close operations by MCP client.
- Added runtime Zod validation and bounded inputs for every tool before browser
  work starts.
- Updated the compatible MCP SDK 1.x dependency to 1.30.0, removing the
  vulnerable Hono transitive dependency reported against 1.29.0.
- Added privacy-aware logging with content and DOM diagnostics disabled by
  default, identifier hashing, URL/path redaction, levels, and JSON output.
- Confined audio downloads to `NOTEBOOKLM_OUTPUT_DIR`, with directory creation,
  filename sanitization, traversal protection, and collision handling.

### Fixed

- Replaced the unverifiable hardcoded `Gemini 2.5` label with
  `model: "google-managed"` and explicit NotebookLM-managed model selection.
- Made `package.json` the runtime source of truth for the MCP identity, banner,
  logs, and HTTP health version.
- Added a shared authenticated-page recovery path for source and audio tools.
- Distinguished an empty NotebookLM account from a broken home-grid selector by
  returning `UI_CHANGED` when the grid cannot be detected.
- Allowed notebook descriptions and collection fields to be cleared during an
  update and stopped returning the library's mutable internal array.
- Made browser locale and timezone configurable and system-derived by default.
- Corrected `setup_auth`, account-grid, quota, and audio-download documentation.

### Added

- Structured error details and MCP `structuredContent` alongside the existing
  JSON text result for compatibility.
- Cross-platform GitHub Actions CI for Node 22/24, package validation, CodeQL,
  Dependabot, and security regression tests.

## [2.1.2] - 2026-07-31

### Fixed

- Removed the artificial 24-hour expiry for `state.json`; saved state is now
  accepted based on readability and structure, while live authentication is
  verified by an actual NotebookLM navigation.
- `get_health` now separates `auth_state_present` from live authentication and
  no longer recommends destructive cleanup from a file-age or presence check.
- Successful NotebookLM navigation and graceful browser shutdown refresh the
  portable cookie backup so Google cookie rotation persists across restarts and
  isolated profiles.

### Changed

- The default `NOTEBOOK_PROFILE_STRATEGY` is now `single`, preventing a locked
  base profile from silently falling back to a clean isolated profile. `auto`
  and `isolated` remain explicit opt-ins for concurrent instances.

## [2.0.0] - 2026-04-30

Major release that closes the issue backlog and replaces the brittle parts of
the v1.x extraction stack with a single source of truth. v1 is no longer
supported.

### Added

- **Streamable-HTTP transport** (`--transport http --port 3000`) using the
  MCP SDK's `StreamableHTTPServerTransport`. Supports the spec's session
  header model so multiple clients can share one server. Closes #4 / #7.
- **`add_source` tool** for programmatic source ingestion (URL or pasted text,
  with auto-confirmed insertion and source-count verification). Closes #25.
- **Audio Overview tools**: `generate_audio` + `download_audio`. Audio is the
  most-asked Studio output; Video / Infographic / Slides are tracked for a
  follow-up. Closes #11 (audio scope).
- **Citations on `ask_question`**: new `source_format` argument (`none`,
  `inline`, `footnotes`, `json`) populates a structured `sources[]` field
  by reading the DOM citation panel after the answer settles. Closes #20.
- **Multi-account support** via `--account <name>` / `NOTEBOOKLM_ACCOUNT`.
  Each account gets an isolated Chrome profile under
  `~/.local/share/notebooklm-mcp/accounts/<name>/`. No credential storage —
  authentication is still handled by Chrome's persistent profile. Closes #2.
- **Bundled-Chromium fallback** (`BROWSER_CHANNEL=chromium` /
  `NOTEBOOKLM_BROWSER_CHANNEL=chromium`). Used automatically when system
  Chrome refuses to launch. Closes #13 (macOS Tahoe), #19 (Windows exit 21).
- **`ANSWER_TIMEOUT_MS`** env var + `browser_options.timeout_ms` parameter
  to override the answer wait. Default raised to 600 s. Closes #14, #27.
- **Provenance envelope** on `ask_question` results: `_provenance` field +
  AI-generated marker prefix (`NOTEBOOKLM_AI_MARKER=false` to opt out).
  Closes #42.

### Changed

- **Streaming-stability answer detection** replaces the broken
  `div.thinking-message` poll. Answers settle when the text is identical
  across N consecutive 750 ms polls. Robust against the 2026 NotebookLM UI
  changes that broke v1.x. Closes #43.
- **`FOLLOW_UP_REMINDER` is opt-in** via `NOTEBOOKLM_FOLLOW_UP_REMINDER=true`.
  The previous default tripped prompt-injection guards on safety-trained
  host agents. Closes #28.
- **Selector registry** (`src/notebooklm/selectors.ts`) is now the single
  source of truth for every CSS / aria selector targeting NotebookLM. UI
  changes from Google now require touching exactly one file.
- **Browser-launch lifecycle** moved into a dedicated module with profile
  strategy fallback (`auto` → isolated profile when the base profile is
  locked) and aggressive shutdown watchdog. Closes #29.
- **Watchdog poll loop**: bounded poll count + Node-side sleep fallback +
  periodic `page.evaluate(() => true)` health check. Defuses zombie tabs
  that previously turned the answer wait into a 100 % CPU spin. Closes #16.
- **Resource error message** for unknown URIs now lists the supported set
  (`notebooklm://library`, `notebooklm://library/{id}`, `notebooklm://metadata`).
  Closes #15.
- **Library metadata accessors** in `src/library/metadata.ts` defend against
  notebooks loaded from disk that omit `topics`/`use_cases`/`content_types`.
  Replaces the bare `.join()` / `.map()` calls that crashed
  `buildAskQuestionDescription`. Closes #33.

### Tooling

- ESLint flat config + Prettier added with `npm run lint`, `npm run format`,
  `npm run check`. Build is now type-safe with no `any` casts and DOM types
  enabled for in-page evaluations.
- TypeScript `lib` widened to `["ES2022", "DOM", "DOM.Iterable"]`.
- New tools registered in MCP profile: `add_source`, `generate_audio`,
  `download_audio` (full profile only by default).

### Removed

- Hard-coded `120 000 ms` answer timeout in `BrowserSession.ask`.
- Unused `ServerState` interface and the dead `as any` chain across
  resource handlers, browser session, shared-context manager, and the
  config env-override path.
- Reliance on `div.thinking-message` for answer completion.

### Migration Notes

- v1 callers that depended on the old answer prefix should set
  `NOTEBOOKLM_AI_MARKER=false` if they want the unprefixed answer back.
- v1 callers that depended on the appended follow-up reminder must opt in
  via `NOTEBOOKLM_FOLLOW_UP_REMINDER=true`.
- The default answer timeout grew from 120 s to 600 s. Lower it explicitly
  via `ANSWER_TIMEOUT_MS` if you relied on the 2-minute ceiling for
  fail-fast behaviour.

## [1.2.0] - 2025-11-21

### Added
- **Tool Profiles System** - Reduce token usage by loading only the tools you need
  - Three profiles: `minimal` (5 tools), `standard` (10 tools), `full` (16 tools)
  - Persistent configuration via `~/.config/notebooklm-mcp/settings.json`
  - Environment variable overrides: `NOTEBOOKLM_PROFILE`, `NOTEBOOKLM_DISABLED_TOOLS`

- **CLI Configuration Commands** - Easy profile management without editing files
  - `npx notebooklm-mcp config get` - Show current configuration
  - `npx notebooklm-mcp config set profile <name>` - Set profile (minimal/standard/full)
  - `npx notebooklm-mcp config set disabled-tools <list>` - Disable specific tools
  - `npx notebooklm-mcp config reset` - Reset to defaults

### Changed
- **Modularized Codebase** - Improved maintainability and code organization
  - Split monolithic `src/tools/index.ts` into `definitions.ts` and `handlers.ts`
  - Extracted resource handling into dedicated `ResourceHandlers` class
  - Cleaner separation of concerns throughout the codebase

### Fixed
- **LibreChat Compatibility** - Fixed "Server does not support completions" error
  - Added `prompts: {}` and `logging: {}` to server capabilities
  - Resolves GitHub Issue #3 for LibreChat integration

- **Thinking Message Detection** - Fixed incomplete answers showing placeholder text
  - Now waits for `div.thinking-message` element to disappear before reading answer
  - Removed unreliable text-based placeholder detection (`PLACEHOLDER_SNIPPETS`)
  - Answers like "Reviewing the content..." or "Looking for answers..." no longer returned prematurely
  - Works reliably across all languages and NotebookLM UI changes

## [1.1.2] - 2025-10-19

### Changed
- **README Documentation** - Added Claude Code Skill reference
  - New badge linking to [notebooklm-skill](https://github.com/PleasePrompto/notebooklm-skill) repository
  - Added prominent callout section explaining Claude Code Skill availability
  - Clarified differences between MCP server and Skill implementations
  - Added navigation link to Skill repository in top menu
  - Both implementations use the same browser automation technology

## [1.1.1] - 2025-10-18

### Fixed
- **Binary executable permissions** - Fixed "Permission denied" error when running via npx
  - Added `postbuild` script that automatically runs `chmod +x dist/index.js`
  - Ensures binary has executable permissions after compilation
  - Fixes installation issue where users couldn't run the MCP server

### Repository
- **Added package-lock.json** - Committed lockfile to repository for reproducible builds
  - Ensures consistent dependency versions across all environments
  - Improves contributor experience with identical development setup
  - Enables `npm ci` for faster, reliable installations in CI/CD
  - Follows npm best practices for library development (2025)

## [1.1.0] - 2025-10-18

### Added
- **Deep Cleanup Tool** - Comprehensive system cleanup for fresh NotebookLM MCP installations
  - Scans entire system for ALL NotebookLM files (installation data, caches, logs, temp files)
  - Finds hidden files in NPM cache, Claude CLI logs, editor logs, system trash, temp backups
  - Shows categorized preview before deletion with exact file list and sizes
  - Safe by design: Always requires explicit confirmation after preview
  - Cross-platform support: Linux, Windows, macOS
  - Enhanced legacy path detection for old config.json files
  - New dependency: globby@^14.0.0 for advanced file pattern matching
- CHANGELOG.md for version tracking
- Changelog badge and link in README.md

### Changed
- **Configuration System Simplified** - No config files needed anymore!
  - `config.json` completely removed - works out of the box with sensible defaults
  - Settings passed as tool parameters (`browser_options`) or environment variables
  - Claude can now control ALL browser settings via tool parameters
  - `saveUserConfig()` and `loadUserConfig()` functions removed
- **Unified Data Paths** - Consolidated from `notebooklm-mcp-nodejs` to `notebooklm-mcp`
  - Linux: `~/.local/share/notebooklm-mcp/` (was: `notebooklm-mcp-nodejs`)
  - macOS: `~/Library/Application Support/notebooklm-mcp/`
  - Windows: `%LOCALAPPDATA%\notebooklm-mcp\`
  - Old paths automatically detected by cleanup tool
- **Advanced Browser Options** - New `browser_options` parameter for browser-based tools
  - Control visibility, typing speed, stealth mode, timeouts, viewport size
  - Stealth settings: Random delays, human typing, mouse movements
  - Typing speed: Configurable WPM range (default: 160-240 WPM)
  - Delays: Configurable min/max delays (default: 100-400ms)
  - Viewport: Configurable size (default: 1024x768, changed from 1920x1080)
  - All settings optional with sensible defaults
- **Default Viewport Size** - Changed from 1920x1080 to 1024x768
  - More reasonable default for most use cases
  - Can be overridden via `browser_options.viewport` parameter
- Config directory (`~/.config/notebooklm-mcp/`) no longer created (not needed)
- Improved logging for sessionStorage (NotebookLM does not use sessionStorage)
- README.md updated to reflect config-less architecture

### Fixed
- **Critical: envPaths() default suffix bug** - `env-paths` library appends `-nodejs` suffix by default
  - All paths were incorrectly created with `-nodejs` suffix
  - Fix: Explicitly pass `{suffix: ""}` to disable default behavior
  - Affects: `config.ts` and `cleanup-manager.ts`
  - Result: Correct paths now used (`notebooklm-mcp` instead of `notebooklm-mcp-nodejs`)
- Enhanced cleanup tool to detect all legacy paths including manual installations
  - Added `getManualLegacyPaths()` method for comprehensive legacy file detection
  - Finds old config.json files across all platforms
  - Cross-platform legacy path detection (Linux XDG dirs, macOS Library, Windows AppData)
- **Library Preservation Option** - cleanup_data can now preserve library.json
  - New parameter: `preserve_library` (default: false)
  - When true: Deletes everything (browser data, caches, logs) EXCEPT library.json
  - Perfect for clean reinstalls without losing notebook configurations
- **Improved Auth Troubleshooting** - Better guidance for authentication issues
  - New `AuthenticationError` class with cleanup suggestions
  - Tool descriptions updated with troubleshooting workflows
  - `get_health` now returns `troubleshooting_tip` when not authenticated
  - Clear workflow: Close Chrome → cleanup_data(preserve_library=true) → setup_auth/re_auth
  - Critical warnings about closing Chrome instances before cleanup
- **Critical: Browser visibility (show_browser) not working** - Fixed headless mode switching
  - **Root cause**: `overrideHeadless` parameter was not passed from `handleAskQuestion` to `SessionManager`
  - **Impact**: `show_browser=true` and `browser_options.show=true` were ignored, browser stayed headless
  - **Solution**:
    - `handleAskQuestion` now calculates and passes `overrideHeadless` parameter correctly
    - `SharedContextManager.getOrCreateContext()` checks for headless mode changes before reusing context
    - `needsHeadlessModeChange()` now checks CONFIG.headless when no override parameter provided
  - **Session behavior**: When browser mode changes (headless ↔ visible):
    - Existing session is automatically closed and recreated with same session ID
    - Browser context is recreated with new visibility mode
    - Chat history is reset (message_count returns to 0)
    - This is necessary because NotebookLM chat state is not persistent across browser restarts
  - **Files changed**: `src/tools/index.ts`, `src/session/shared-context-manager.ts`

### Removed
- Empty postinstall scripts (cleaner codebase)
  - Deleted: `src/postinstall.ts`, `dist/postinstall.js`, type definitions
  - Removed: `postinstall` npm script from package.json
  - Follows DRY & KISS principles

## [1.0.5] - 2025-10-17

### Changed
- Documentation improvements
- Updated README installation instructions

## [1.0.4] - 2025-10-17

### Changed
- Enhanced usage examples in documentation
- Fixed formatting in usage guide

## [1.0.3] - 2025-10-16

### Changed
- Improved troubleshooting guide
- Added common issues and solutions

## [1.0.2] - 2025-10-16

### Fixed
- Fixed typos in documentation
- Clarified authentication flow

## [1.0.1] - 2025-10-16

### Changed
- Enhanced README with better examples
- Added more detailed setup instructions

## [1.0.0] - 2025-10-16

### Added
- Initial release
- NotebookLM integration via Model Context Protocol (MCP)
- Session-based conversations with Gemini 2.5
- Source-grounded answers from notebook documents
- Notebook library management system
- Google authentication with persistent browser sessions
- 16 MCP tools for comprehensive NotebookLM interaction
- Support for Claude Code, Codex, Cursor, and other MCP clients
- TypeScript implementation with full type safety
- Playwright browser automation with stealth mode
