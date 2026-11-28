# Changelog

All notable changes to **Interview Loop Kit** are documented here.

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
