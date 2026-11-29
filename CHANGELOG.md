# Changelog

All notable changes to **Interview Loop Kit** are documented here.

## [3.2.0] - 2026-11-29 (development — G3c Single-Atomic-Write Redesign & Fail-Closed Hardening)
### Redesigned Architecture
- **Single-Atomic-Write Immutable Decision Storage (`decision:<issueKey>:<evidenceFingerprint>`):** Replaced multi-key reservation/sequence choreography with one single atomic `kvs.set(key, record, { keyPolicy: 'FAIL_IF_EXISTS' })` per `(issueKey, evidenceFingerprint)`. Identical concurrent requests (even under 450ms slow-write races) and retries after transient 503 failures converge deterministically on **exactly 1 record** (`idempotentReplay: true`); conflicting decisions on the same evidence version return `alreadyDecidedForEvidence: true`; current decision lookup uses strongly consistent `kvs.get(decisionKey)`.
- **Zero Jira Entity Property Writes & Strictly Read-Only Legacy Support:** Removed all writes to Jira issue properties (`interview-loop-kit`, `interview-loop-memo`, `interview-loop-approval`). Pre-v3 legacy KVS records and legacy Jira properties are read strictly read-only alongside new records (never overwritten or deleted), with explicit HTTP status reporting (`readJiraIssuePropertyWithStatus`) so transient 503 errors are never mistaken for missing data.
- **Live-Only Per-Caller Memo Computation (Zero Comment Quotes/Names in KVS):** Stopped caching full memos (`memo:<issueKey>`) in KVS; stores only non-PII `memo-meta:<issueKey>` (`generatedAt`, `evidenceFingerprint`). Every read, draft comment, and Decision Brief computes live from the invoking user's currently visible unrestricted Jira comments so public→restricted or deleted comments disappear immediately.
- **Fail-Closed Confluence Publishing (`parentId` & 404 Protection):** Verifies both `sameSpace` AND `sameParent` on existing pages (aborting with `parentMismatch: true` instead of silently mutating root/other-parent pages) and aborts on ANY `getConfluencePageById` error including HTTP 404 (because Confluence REST v2 masks permission-denied pages as 404).
- **JD-Derived Task Source Guard & Project Admin Account Anonymization:** Enforced Confluence JD read verification in `createInterviewerSubtasks`, replaced raw Confluence JD excerpts in Jira tasks with Page ID links, omitted parent candidate summaries on fallback linked Tasks, included `issuelinks` in Hub search, and added a Project Administrator `anonymizeApproverAccount` privacy resolver.
- **Fault-Injection & Property-Based Verification:** Expanded offline automated test suite from 32 to **37/37 passing tests** (including 450ms race test, 503 legacy read test, Confluence parent/404 tests, and a 32-combination property-based fault matrix).

## [3.1.0] - 2026-11-29 (development — G3b Re-Audit Remediation)
### Security, Idempotency & Data Preservation
- **Reservation-First Atomic Idempotency & Eventual-Consistency Defense:** Claiming `approval-idem:<issueKey>:<key>` with `keyPolicy: 'FAIL_IF_EXISTS'` and payload `requestHash` before allocating sequence slots ensures identical concurrent approval calls and post-`transact()` failure retries always converge on **exactly 1 entry** (while rejecting mismatched payload reuse). Added monotonic `approval-seq:<issueKey>`, unlimited cursor pagination, and direct slot probing in `loadApprovalHistory` so delayed KVS prefix queries never hide recent writes or invert the latest pointer.
- **Identical Live Evidence Freshness Across All Surfaces:** Unified `evaluateLiveEvidenceState` across `jira:issuePanel`, `jira:projectPage` (Hiring Loop Hub), `get-interview-kit`, and Confluence Decision Brief publishing; made `expectedMemoFingerprint` mandatory on `recordHumanApproval`; auto-reset the governance acknowledgement checkbox when memo evidence changes; and added point-in-time snapshot timestamps + Jira live-status links in published Confluence Decision Briefs.
- **Source Visibility Preservation (Jira Comments & Confluence JDs):** Excluded role/group-restricted Jira comments (`comment.visibility`) from shared KVS memos, public Jira draft comments, and Confluence exports; re-verified Confluence JD read access via `api.asUser()` before returning cached kits/memos or rendering Hub metrics (failing closed when caller lacks source page access); tracked app-created comment IDs (`app-comments:<issueKey>`) and keyed ordinary Jira commenters by `authorAccountId`.
- **Zero-Loss Pre-v3 Migration & Provenance Preservation:** Preserved pre-v3 Jira-property-only decisions once into restricted KVS (`legacy-approval-ref:<issueKey>`, tagged `UNVERIFIED_LEGACY_REFERENCE`) before updating the Jira property, kept them visible separately alongside new v3 entries, preserved `LEGACY_PRE_V3_KVS` trust tags on pre-v3 KVS records without upgrading them, and added `legacyKitReference` rebuild hints.
- **Zero-PII / Zero-Verdict Jira Properties (`schemaVersion: 3`) & Confluence Redaction:** Removed `approverAccountId` and `decision` verdict from Jira `interview-loop-approval` properties (storing only `hasHumanReview`, sequence, timestamp, fingerprint, count); stored `approverAccountId` only in KVS (resolving display names live on render); anonymized interviewer names (`Panelist #1`, …) and consistently redacted protected-characteristic phrases across **all** Confluence Decision Brief columns; added optional restricted `parentId` support; and made Confluence page update errors fail closed instead of creating unrestricted root pages.
- **Split-KVS Fallback Linked-Task Continuity:** Added `issuelinks` extraction to `getJiraIssue` and merged linked `[Interview]` tasks in `mergeSubtasksWithLiveJira` so non-subtask projects restore Confluence-created tasks with zero duplicates.
- **Expanded Verification:** Expanded offline automated test suite from 25 to **32/32 passing tests** (7 minimal scopes, Runs on Atlassian eligible).

## [3.0.0] - 2026-11-29 (development — G3 Security, Governance & Privacy Remediation)
### Security & Governance
- **Server-Side Caller Authorization (`api.asUser()` + `/rest/api/3/mypermissions` + `/rest/api/3/myself`):** Switched all Jira REST v3 and Confluence REST v2 calls from `api.asApp()` to `api.asUser()` with zero new scopes. Every resolver and action now validates caller authentication (`accountId`), binds resource IDs strictly to trusted `context.extension.*`, and enforces per-issue/project permissions (`BROWSE_PROJECTS`, `ADD_COMMENTS`, `EDIT_ISSUES`, `CREATE_ISSUES`, and `EDIT_ISSUES` + `TRANSITION_ISSUES`/`ADMINISTER_PROJECTS` for `recordHumanApproval`).
- **SHA-256 Evidence-Version Binding & Stale Approval Detection:** Added deterministic `computeEvidenceFingerprint` over the kit and all paginated non-app Jira comments. `recordHumanApproval` rejects stale memos (`staleMemo: true`), enforces `ALLOWED_HUMAN_DECISIONS`, strict boolean `acknowledgeUnresolvedFlags`, complete-memo validation, and comment-truncation blocking; post-approval feedback edits automatically flip status to **Re-Review Required** across Jira UI, Hub, Rovo actions, and Confluence Decision Briefs.
- **Authoritative Signer Identity & Opt-In Audit Comments:** Approval signer identity comes strictly from Jira `/rest/api/3/myself` (never spoofable client text), and Jira audit comment posting is strictly opt-in (`postAuditComment` defaults to `false`) and decoupled so comment outages never roll back durable KVS commits.
- **Atomic, Concurrency-Safe Audit Trail (`@forge/kvs`):** Replaced read-modify-write array appends with per-entry immutable KVS keys (`approval-entry:<issueKey>:00000N`) allocated via `keyPolicy: 'FAIL_IF_EXISTS'`, idempotency receipts (`approval-idem:<issueKey>:<key>`), `kvs.transact()` pointer updates, `WhereConditions.beginsWith` self-healing reads, and automatic legacy single-approval (`approval:<issueKey>`) backfill into `000001` with zero data loss.
### Privacy, Storage & Confluence Safety
- **Zero-PII Jira Issue Properties & Untrusted Legacy Isolation:** Stripped JD excerpts, real names, bias/vague quotes, and decision rationales from Jira issue properties (`schemaVersion: 2`); legacy property-only approvals are explicitly surfaced as `UNVERIFIED_LEGACY_REFERENCE` and never promoted into verified KVS history.
- **Explicit Confluence Space Selection & Anti-Overwrite Ownership Markers:** Required explicit target space selection before publishing or demo JD creation; embedded `interview-loop-kit:<docType>:<issueKey>` ownership markers and checked `sameSpace && marker` before updating so unrelated manual pages are never overwritten (disambiguating title on collision instead). Omitted raw `accountId` and verbatim protected-characteristic excerpts from published Confluence Decision Briefs.
- **Split-KVS Jira↔Confluence Continuity:** Made Jira the canonical KVS store — `confluence:contentAction` marks `Interview Loop Auto-Init: pending` in the Jira description and creates native Jira sub-tasks directly without writing to Confluence's isolated KVS; `jira:issuePanel` auto-materializes the full kit into Jira KVS on first open and merges live native Jira sub-tasks.
- **Least-Privilege Scope Reduction (8 → 7 Scopes):** Removed unused `search:confluence` scope from `manifest.yml` (major version `3.0.0`, Runs on Atlassian eligible).
### Fixed & Polished
- Replaced bare `'safety'` keyword in `safety-hygiene-compliance` with care-specific phrases and added `'brand safety'` (Marketing) / `'data privacy'` (Finance) so non-clinic JDs never false-match clinic competencies.
- Paginated Jira comment fetching up to 500 comments with truncation transparency (`commentsTruncated`, `INCOMPLETE_COMMENT_HISTORY`), deduplicated calibration scores per distinct interviewer, tightened line-0 canonical app comment filtering, renamed Hub KPIs truthfully (`Human Reviewed`, `Proceed`, `Re-Review`), added non-hiring issue filtering in Hub, and added missing-comment recovery on partial demo reruns.
- Expanded offline automated test suite from 19 to **25/25 passing tests** using strictly fictional names and `api.asUser()`-only mocks.

## [2.7.0] - 2026-11-29 (development)
### Added
- **12-Competency Universal Business Teams Catalog:** Added 6 non-clinic competencies (`Sales & Customer Discovery`, `Marketing & Campaign Execution`, `HR & People Operations`, `Finance & Compliance Controls`, `Support & SLA Triage`, `Stakeholder & Project Alignment`) with word-boundary matching and domain affinity tie-breaking.
- **Dynamic JD Anchoring & Confluence Custom Competencies:** Detects tools/standards (EHR, HIPAA, Salesforce, HubSpot, BambooHR, QuickBooks, Zendesk, GA4, SOC 2, Payroll, etc.) and schedule signals, attaches a distinct `JD-Anchored Probe` to each competency, and parses Confluence HTML `<table>`/`<ul>` or Markdown `## Custom Competencies` sections with priority placement.
- **Approval Governance Gate:** Client- and server-enforced human-accountability confirmation checkbox required before recording `PROCEED_TO_OFFER` when bias-risk, missing-score, or calibration-split flags remain unresolved.
- **Immutable Human Decision Audit Trail:** Append-only approval history (`approvalHistory:<issueKey>`) preserving legacy single-approval records without data loss, optional Jira audit summary comment posting, and audit trail archiving in Confluence Decision Briefs.
- **Signed-In Jira User Auto-Detection:** Resolves current user `displayName` via existing `read:jira-user` scope (zero new scopes) to pre-fill approving manager and interviewer fields.
### Improved
- Controlled tab state in `jira:issuePanel` preserves the active tab across state refreshes.

## [2.5.0] - 2026-11-29 (development)
### Added
- **Project Hiring Pipeline Hub (`jira:projectPage` — `Hiring Loop Hub`):** Project-level dashboard comparing candidate score coverage, calibration splits, vague-note and protected-characteristic bias flags, interviewer sub-task status, Confluence links, and human approvals.
- **1-Click Zero-CLI Fictional Demo Seeder:** Confirmation-modal-gated **"Load Fictional Demo Loop"** inside `Hiring Loop Hub` (`api.asApp()`, zero external egress) creating/reusing 1 Confluence JD and 3 fictional candidates (missing score, 2-point calibration split, and HIGH-severity bias risk flag).
- **Confluence JD Entry (`confluence:contentAction` — `Start Hiring Loop in Jira`):** Launches from Confluence page `•••` → `Apps` to preview competencies, create a linked Jira candidate issue, initialize the structured interview kit, and optionally assign 4 interviewer sub-tasks.
- **1-Click Interviewer Sub-task Assignment:** Idempotently creates 4 competency-specific Jira sub-tasks (with automatic linked-Task fallback if sub-task issue types are disabled) pre-filled with STAR questions, 1–4 rubrics, and Do-Not-Ask reminders.
- **Confluence Kit & Decision Brief Publishing:** Idempotent create-or-update publishing of Interview Kits and Draft/Approved Hiring Decision Briefs to Confluence using the existing `write:page:confluence` scope, with automatic Jira comment links ignored by the feedback analyzer.
- **2027-01-05 `app.rovo` Metadata:** Added `app.rovo` (`tag`, `description`, `keywords`) to `manifest.yml` for `rovo:mcp` compliance (zero new scopes, zero changes to Rovo actions).
### Fixed
- Hardened `loadInterviewKit` Jira issue property fallback and UI Kit rendering so partial issue-property mirrors never cause crashes on KVS miss across environments.
### Removed
- Removed unused development `demoOpsHandler` code from `src/index.js`.

## [2.3.0] - 2026-11-27
### Improved
- Compacted the Jira Issue Panel **Competency Evidence Matrix** and **Flagged Vague Judgements** tables from 4 columns to 3 columns so status lozenges and coaching text never clip horizontally in narrow Jira split-pane issue views.
- Tightened **Do Not Ask** protected-characteristic category labels (`Age`, `Family & Pregnancy`, `Health & Disability`, `Religion & Holidays`, `Origin & Language`, `Finances & Housing`) to eliminate mid-word wrapping.
- Re-captured all 14 live verification screenshots in English (US) Atlassian UI and re-rendered the 1080p captioned demo video (`docs/demo.mp4`).
- Updated `README.md` with transparent AI-agent authoring disclosure, relative screenshot previews, and public-repo hygiene review.

## [2.2.0] - 2026-11-27
### Changed
- Removed temporary development `webtrigger` module and `demo-ops` function from `manifest.yml` after one-time demo seeding; verified app **eligible for Runs on Atlassian** via `forge eligibility` with zero external egress.

## [2.0.0] - 2026-11-27
### Added
- Initial Atlassian Forge (`nodejs24.x`) app with `jira:issuePanel` (`@forge/react` v12), `rovo:agent` (`Interview Kit Builder`), `rovo:mcp` (`Interview Loop Kit MCP`), and 3 shared `action` modules (`build-interview-kit`, `analyze-candidate-feedback`, `get-interview-kit`).
- Pure zero-egress domain engines (`kitEngine.js`, `feedbackEngine.js`) with 1–4 anchored rubrics, 6 Do-Not-Ask guardrails, vague-judgement coaching, missing-score & 2-point calibration split detection, bias-risk flags, and strict human-in-the-loop approval (`DRAFT_PENDING_HUMAN_APPROVAL`).
- 9 automated Node unit tests (`test/engines.test.mjs`, `test/resolvers.test.mjs`) with mocked Jira v3, Confluence v2, and Forge KVS APIs.
- Idempotent fictional demo seeding script (`scripts/seed-demo.mjs`).
