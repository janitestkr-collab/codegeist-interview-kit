# Interview Loop Kit (Atlassian Forge App)

Structured interview kits, evidence-quality audits, and human-accountable hiring decision workflows built on **Atlassian Forge (`nodejs24.x`)** for **Codegeist 2026** (Category: **Apps for Business Teams**; Primary Bonus Track: **Best Agents — Rovo**; additional `rovo:mcp` + `SKILL.md` compatibility).

- **Live Demo Video (Production `3.0.0` / release `v3.5.1`, 3:57, continuous live Jira & Confluence walkthrough — Kokoro-82M Apache-2.0 voiceover, royalty-free procedural BGM/SFX, and synced captions, 100% fictional data):** https://youtu.be/98bQ_Tls9zA
- **Interactive Product & Architecture Showcase (GitHub Pages `/docs`):** https://janitestkr-collab.github.io/codegeist-interview-kit/
- **Devpost Submission:** https://devpost.com/software/interview-loop-kit
- **Forge Installation Link (Production `3.0.0` = release v3.5.1, Jira & Confluence):** [Install Interview Loop Kit](https://developer.atlassian.com/console/install/538f857b-bca0-4b20-b250-deea853c2eb9?signature=AYABeCpd%2FVrMS%2Fx8%2B8B4yDRbPvIAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucB2kCOxyYCLi%2FpDTGYdRsovAAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDJlTlauYjUjlGBtZQwIBEIA7NMrufjO7fsp7xw2xilq8ZrCSiBUqRNYW3Qs2meLO8zRluuQ5Aa6jNJAmnnx8zogsrNdsFfaSDENVAecAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgFSiTH5jqohEEliJ6VNPCTwAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMInA5CnT8X1CB2TM1AgEQgDuuSJjwQCjHXbPa9Cf32TZSPYyxrMrPR%2F5QYQkzZsHdwS2Iaxm2onSoEjQpRFBRuZsfSCOMVq9nJ%2BZaswAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAbHZpA9cuchzIKqFwgRmvFkAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAxamqUacjV16SR5LUkCARCAOwd5Gr7ovMod%2BsAaHIi5uEGOASs5epoBk0gfqTRBisT6ILeKzymL02VWTNH8EPWAQmb4lnRnmm311HJnAgAAAAAMAAAQAAAAAAAAAAAAAAAAAEWez6MJEjNUUzK4m2VGs2f%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADJ9Bedl8f1ApYQhQJRMD4gBlVV8zSl9mtBtPd3Z41yzPq%2Fnf%2FJCqhIzYtZovn7Z6adjAnXxepKW6XVaMATzUQVdFdA%3D&product=jira&product=confluence)
- **Source Repository:** `https://github.com/janitestkr-collab/codegeist-interview-kit`
- **License:** [MIT](./LICENSE) · **Privacy Policy:** [PRIVACY.md](./PRIVACY.md) · **Changelog:** [CHANGELOG.md](./CHANGELOG.md) · **MCP Skill Reference:** [SKILL.md](./SKILL.md)

---

## Why We Built It

Small clinics (pediatric, dental, family care), childcare centres, and lean business teams often coordinate hiring directly in Confluence and Jira without a dedicated ATS. Ad-hoc interview questions and subjective debrief notes (*"seemed nice"*, *"good energy"*, *"natural fit"*) can let key job competencies go unscored, hide interviewer score disagreements, or lead to protected-characteristic commentary.

## What It Does (Production 3.0.0 / Release v3.5.1)

1. **Dynamic JD Parsing, 12-Competency Business Catalog & Custom Competencies (`kitEngine.js`):**
   - Reads a Confluence job description page (or Jira issue description) under the invoking user's permissions (`api.asUser()`), re-verifying Confluence JD read access and comparing its live normalized content hash on every read, memo analysis, task creation, and publish so users without source page access cannot view cached JD derivatives.
   - Selects 4 role-grounded competencies from a **12-competency catalog** spanning healthcare/childcare and general Business Teams (*Sales, Marketing, HR/People Ops, Finance/Compliance, Support/SLA, Stakeholder/Project*), prioritizing any user-authored `Custom Competencies` table or bullet list in the JD.
   - Detects JD tools/standards and schedule requirements (stored only as normalized tags such as `7:30am-3pm, weekends, on-call`), builds structured keyword/tool-anchored probes (never storing raw JD excerpts, `roleHighlights` prose, custom-competency criteria sentences, candidate-bearing Jira summaries, or any email address — ASCII or internationalized — in KVS; custom criteria text is shown live from the JD after the caller's source access is re-verified), and generates 2 STAR behavioural questions with follow-ups, a 1–4 anchored scoring rubric, and a 6-category **Do Not Ask** reference guardrail table.
2. **Live Caller-Scoped Evidence Matrix, Quality Flags & Criteria-Bound Evidence Fingerprint (`feedbackEngine.js`):**
   - Paginates through Jira candidate comments (up to 500 comments, reporting only analyzed unrestricted comments when truncated and blocking `PROCEED_TO_OFFER`), excludes role/group-restricted Jira comments (`comment.visibility`) from shared analysis/exports, and tracks app-created comment IDs (with canonical line-0 fallback).
   - **Live computation (zero cached quotes/names in KVS):** Memo quotes, scores, and draft text are computed live per caller from currently visible unrestricted Jira comments (storing only non-PII `memo-meta:<issueKey>` `{ generatedAt, evidenceFingerprint }` in KVS), so edits, visibility restrictions, or deletions take effect immediately on live views and newly generated exports. *(Optionally posting a Jira draft comment creates a static point-in-time Jira comment snapshot, disclosed in the UI.)*
   - Groups concrete observable quotes by competency and maps competency names and order-/title-independent task references (`Custom Competency #1 [CC-1A2B3C4D] (3/4)`) to the exact competency, so reordering, renaming, or removing JD rows never moves a score to another competency; number-only references are scored only while that position never pointed at another competency, and every unmatched reference is listed for re-review. Interviewers are told apart by Jira author account (plus an optional `Interviewer:` label), so two people with the same display name still produce a calibration split. Flags subjective clichés lacking observable evidence with coaching prompts, missing competency scores, 2+ point score splits across distinct interviewers, and explicit protected-characteristic phrase matches.
   - Computes a **content-stable SHA-256 `evidenceFingerprint`** over ALL meaningful evaluation criteria (role, competencies, summaries, keywords, probes, questions, follow-ups, `lookFor`, rubrics, and live JD `sourceContentHash` — independent of volatile kit/comment timestamps) and unrestricted comments so refreshing an unchanged kit preserves the exact same fingerprint, while editing JD evaluation criteria OR comments immediately flips **every live surface** (Issue Panel, Hiring Loop Hub, `get-interview-kit`, and newly published Decision Briefs) to `Re-Review Required`.
3. **Project Hiring Pipeline Hub (`jira:projectPage`), 1-Click Demo Loader & Admin Privacy Cleanup:**
   - Scans the latest 50 project issues (including `subtasks` and `issuelinks` for fallback tasks), filters out non-hiring project issues by default, displays KPI cards (*Total Candidates*, *Kits Ready*, *Calibration Splits*, *Bias/Evidence Warnings*, *Human Reviewed*), and checks live evidence freshness.
   - Includes a confirmation-modal-gated 1-click **Load Fictional Demo Loop** button (zero CLI/external calls) that seeds 3 fictional candidates (*Priya Nair* missing score, *Jordan Alvarez* 2/4 vs 4/4 calibration split, *Sam Rivera* high-severity bias mention) and recovers missing comments on sequential reruns.
   - Includes **Project Administrator Privacy Cleanup UI** in both **Hiring Loop Hub** (up to 50 recent issues) and **Issue Panel Tab 3** (accessible even on legacy v2 issues before drafting a new memo) to anonymize a target `accountId` → `ERASED_USER`, clear legacy cached `reviewerName`, and purge pre-v3 `memo:<issueKey>` records, failing explicitly (`FAILED_UNAVAILABLE`) on storage outages rather than showing 0 records.
4. **Bidirectional Jira ↔ Confluence Workflow (`confluence:contentAction` + Tasks + Fail-Closed Publishing):**
   - **Confluence Entry:** From any Confluence JD page (`••• → Apps → Start Hiring Loop in Jira`), creates a linked Jira candidate issue. The role field defaults to a generic label derived from the detected workplace (for example `Hiring Role (Small Clinic & Healthcare Operations)`), and a role equal to the JD page title is never copied into the Jira summary or description whose kit auto-initializes in Jira storage on first open (with retryable `pendingConfluenceJdId` if the first opener lacked Confluence JD access).
   - **Role-Based Interview Tasks:** 1-click creation of 4 Jira sub-tasks (with `Task` + `Relates` link fallback restored via `issuelinks` across Panel and Hub; idempotent on sequential reruns). KVS `subtasks:<issueKey>` stores operational IDs only. For Confluence-sourced kits and fallback linked Tasks, custom competencies never copy user-authored custom names, owners, descriptions, `lookFor` criteria, or JD excerpts into Jira tasks—emitting standardized generic prompts (`Custom Competency #N [CC-XXXXXXXX]`) plus a plain-text source Page ID reference; structured feedback on Confluence custom competencies also posts as `Custom Competency #N [CC-XXXXXXXX] (score/4)` so comments score on the right competency without leaking custom JD titles.
   - **Fail-Closed Confluence Publishing:** Publishes Interview Kits and point-in-time Decision Briefs (titled `Hiring Decision Brief (<issueKey>)`, omitting candidate personal names from page titles and KVS `published:<issueKey>`) only into an explicitly selected Confluence space and optional restricted parent page. Within the same space on an app-owned page, aborts without mutating or creating pages if the existing page cannot be verified (`404`/`403`/error) or if the selected parent page differs from the existing page's parent.
5. **One Decision Model for Every Surface (`docs/DECISION_MODEL.md`):**
   - Auto-decisions are permanently disabled. Server verifies caller authentication, Jira `EDIT_ISSUES` + (`TRANSITION_ISSUES` or `ADMINISTER_PROJECTS`) permissions, non-spoofable signer resolution (`/rest/api/3/myself`), mandatory `expectedMemoFingerprint`, strict decision allowlists, and an explicit accountability checkbox before `PROCEED_TO_OFFER` when flags remain unresolved.
   - Decisions are appended to an issue-local log (`decision:<issueKey>:log-NNNNNN`, one `FAIL_IF_EXISTS` write per slot) with a PII-free head pointer. The **latest decision is the highest log slot** (commit order), found with strongly consistent direct reads only; only that decision is compared with the live evidence fingerprint. A newer "Do Not Proceed" therefore stays the latest even if the evidence later returns to what an older offer saw. Approvals are refused while the stored kit was built from different JD content than the live source (`kitOutdated`), while the latest decision cannot be read (`UNAVAILABLE`, nothing written), when the latest decision already covers this exact evidence, or when someone recorded a newer decision after the reviewer loaded the page.
   - The Issue Panel, Hiring Loop Hub, `get-interview-kit` / `analyze-candidate-feedback`, Decision Brief publishing, and the approval response all read through one function (`readCurrentDecisionView`), so they show the same latest decision and the same `CURRENT` / `STALE` / `UNAVAILABLE` status. Writes **zero** Jira entity properties since `v3.2.0`; pre-v3.5 KVS keys and pre-v3 Jira properties are read strictly read-only with distinct legacy provenance labels.
6. **Rovo Agent (`rovo:agent`), Atlassian MCP (`rovo:mcp` + `app.rovo`) & Runs on Atlassian:**
   - Exposes `build-interview-kit`, `analyze-candidate-feedback`, and `get-interview-kit` to Rovo Agent and `rovo:mcp` (`app.rovo` metadata included for 2027-01-05 compliance).
   - **Data Boundary:** Zero direct third-party API calls (`Runs on Atlassian` eligible). Optional Rovo and external MCP clients remain governed by their own terms and plan/credit availability.

### Decision State Machine (`v3.5.1`, full definition in `docs/DECISION_MODEL.md`)

```mermaid
stateDiagram-v2
    [*] --> NONE: Kit built (kit:<issueKey>; no emails, no JD criteria prose)
    NONE --> CURRENT: Record decision -> log slot n+1 (FAIL_IF_EXISTS), latest fp == live fp
    CURRENT --> CURRENT: Identical retry (incl. after 503) -> idempotent replay of the same record
    CURRENT --> REJECTED: Different decision on the same evidence -> alreadyDecidedForEvidence
    CURRENT --> STALE: Comment added/edited/deleted/restricted, JD changed, or kit refreshed with new criteria
    STALE --> CURRENT: Re-analyze + record a NEW decision (new log slot becomes the latest)
    STALE --> STALE: Evidence returns to an OLDER decision's fingerprint (history never becomes current again)
    CURRENT --> UNAVAILABLE: Decision log cannot be read (no 0-decision / Draft display, no write, no brief)
    STALE --> UNAVAILABLE
```

---

## Architecture

- `manifest.yml` — Forge manifest (`nodejs24.x`, `jira:issuePanel`, `jira:projectPage`, `confluence:contentAction`, `rovo:agent`, `rovo:mcp`, `app.rovo`, 3 shared `action` modules, 7 minimal scopes, zero external egress).
- `src/domain/kitEngine.js` — Pure 12-competency catalog, dynamic JD parser, Confluence Custom Competencies parser, email redaction, `computeSourceContentHash`, and Do-Not-Ask reference table.
- `src/domain/feedbackEngine.js` — Pure evidence vs. vague-impression analyzer, `Custom Competency #N` reference matcher, distinct-interviewer calibration split detector, criteria-bound SHA-256 evidence fingerprinting, and strict governance gate.
- `src/domain/confluenceFormatter.js` — XML-escaped Confluence storage XHTML builders with ownership markers, custom-competency task guards, and PII minimization.
- `src/domain/demoSeedData.js` — Shared 100% fictional 3-candidate demo dataset.
- `src/domain/decisionModel.js` — Pure decision-model rules: latest-decision status (`CURRENT` / `STALE` / `UNAVAILABLE` / `NONE`), kit-outdated check, history ordering.
- `src/services/atlassianService.js` — User-scoped (`api.asUser()`) Jira v3 & Confluence v2 client, `/rest/api/3/mypermissions` checks, paginated comment fetcher, email-stripped KVS persistence, append-only decision log (`decision:<issueKey>:log-NNNNNN` + PII-free `decision-head:<issueKey>`), fail-explicit KVS read/cleanup error handling, zero Jira property writes since `v3.2.0` (read-only legacy inspection), and fail-closed Confluence publisher.
- `src/index.js` — Auth-hardened Forge resolvers (`panelHandler`, `hubHandler`, `confluenceActionHandler`) and shared Rovo/MCP action handlers.
- `src/frontend/` — Native UI Kit v12 frontends (`index.jsx`, `projectHub.jsx`, `confluenceAction.jsx`) showing latest decision, legacy references, unavailable states, and Issue/Project Admin Privacy Cleanup controls (accessible even before drafting a new memo).
- `test/audit-scenarios.test.mjs` — **30 audit scenario tests** replaying every failure scenario from the independent audits (G3 → G3g) literally, plus a v2.0.0 production-data fixture and a v3.5.0 decision fixture (`test/fixtures/`).
- `test/engines.test.mjs` & `test/resolvers.test.mjs` — **47 automated offline Node unit tests** (`api.asUser()`-only mock, shared with the audit suite via `test/support/mockAtlassian.mjs`) including a 32-combination property-based fault-injection matrix, live JD criteria invalidation across all 4 surfaces, `Custom Competency #1 (3/4)` score recovery & structured-feedback privacy, zero-email KVS verification, `503_after` pointer repair, KVS outage fail-explicit tests, fail-closed Confluence parent/404 checks, and Issue/Project Admin privacy cleanup.

---

## Install, Test & Run

### 1. Local Automated Tests (Offline)
```bash
npm install
npm test
node scripts/seed-demo.mjs --dry-run
```

### 2. Deploy & Install on Your Atlassian Cloud Site
> Before deploying from source, replace `app.id` in `manifest.yml` by running `forge register`.

```bash
forge register "Interview Loop Kit"
forge lint
forge deploy -e development --non-interactive
forge install --product Jira --site <your-site>.atlassian.net -e development --confirm-scopes --non-interactive
forge install --product Confluence --site <your-site>.atlassian.net -e development --confirm-scopes --non-interactive
```

### 3. Try It in 1 Click (No CLI Needed)
Open any Jira project → click **Hiring Loop Hub** in the project navigation → click **Load Fictional Demo Loop** to seed 3 clearly labeled fictional candidates inside Jira (and optionally 1 Confluence JD page in your chosen space).

---

## Assumptions and Known Limitations

### What Is Guaranteed (offline tests: 77/77 — 47 unit + 30 audit scenarios)
- **Zero direct third-party egress & least privilege:** `manifest.yml` declares 7 minimal Jira/Confluence/storage scopes and zero `permissions.external` or webtriggers (`Runs on Atlassian` eligible). All Jira and Confluence API calls execute strictly as the invoking user (`api.asUser()`).
- **One latest decision, read the same way everywhere:** The latest decision is the newest log entry (commit order). Issue Panel, Hiring Loop Hub, `get-interview-kit`, and newly published Decision Briefs show that same decision and status; an older decision never becomes current again, even when the evidence returns to what it saw.
- **Criteria-bound approvals:** Editing JD evaluation criteria (including live Confluence JD pages) or unrestricted Jira comments immediately invalidates the latest decision on all surfaces, and a new approval is refused until the kit is refreshed from the current JD. Storage read errors show `UNAVAILABLE` (never "0 decisions" or "Draft"), block recording before any write, block Decision Brief publishing, and make cleanup report `FAILED_UNAVAILABLE`.
- **Stable score attribution:** Structured feedback and interviewer tasks use title-free `[CC-XXXXXXXX]` references, so reordering or deleting JD custom rows never moves an existing score; number-only references that are ambiguous or point at a missing position are listed for re-review instead of being scored, and ambiguous positions are part of the evidence fingerprint.
- **Minimal KVS storage:** No email address (ASCII or internationalized), raw JD excerpt, custom-criteria sentence, schedule free text, title-derived task id, cached interviewer quote, or Jira issue property write (since `v3.2.0`) is stored by `v3.5.0`. Admin cleanup also removes email addresses left in rationales by earlier versions.

### What Is Not Guaranteed / Explicit Scope Limits
- **Not a legal ledger:** Every decision is kept in an append-only per-issue log (the panel shows the newest 100), but project administrators can anonymize account ids and site administrators control Forge storage; it is not a tamper-proof compliance archive.
- **Free-text fields:** Competency names, owner labels, the role title, and decision rationales are stored as entered (rationales with email addresses removed). Use role titles rather than personal names in JD tables, and avoid personal identifiers in rationales.
- **Concurrency:** Two people deciding at the same moment: one is recorded, the other is told to reload. Behaviour was verified against an in-memory Forge KVS mock (including injected 503s, delays, and lagging list queries), not under real cloud concurrency.
- **Rule-based coaching only:** Deterministic heuristics detect explicit vague/bias phrases for human review; the app makes no claims of bias elimination, legal compliance, or hiring-outcome metrics.
- **Static snapshots & plain-text references:** Optional Jira draft/summary comments and published Confluence pages are point-in-time snapshots. Confluence JD references inside Jira task descriptions are plain-text Page ID references, not clickable ADF links. Renaming a custom competency in the JD makes it a new competency (older references are flagged for re-review).
- **Bounded scans & sequential idempotency:** Hiring Loop Hub and Project Admin Privacy Cleanup scan the **latest 50 Jira issues**; Jira comment pagination caps at **500 comments** (blocking `PROCEED_TO_OFFER` when truncated). Demo seeding and task-creation idempotency were tested on sequential reruns and injected partial failures (not concurrent parallel task creation).
- **Privacy & external boundaries:** No `report:personal-data` scope or external backend is declared, so there is no automated scheduled GDPR polling webhook; Project Admins use the in-app Cleanup UI, and pre-v3 Jira properties/Confluence pages are cleaned directly in Jira/Confluence. Kits stored before `v3.5.0` keep their old criteria text until **Refresh Interview Kit** is run. All core workflows work without Rovo; optional Rovo Chat depends on the target site's plan/credits, and `rovo:mcp` has passed `forge lint`/deploy/install but has not been tested end-to-end from an external third-party MCP client.

---

## AI & Tooling Disclosure

This project was planned, coded, tested, deployed, verified, and documented largely by AI agents (Anthropic Claude coordinator, Google Gemini implementation worker, and OpenAI Codex independent auditor) running on the entrant's computer under the entrant's accounts and instructions. The entrant decided to enter Codegeist 2026 and approved the Atlassian Forge developer terms within the free tier. At runtime, the app makes zero external LLM calls; Atlassian Rovo orchestration runs natively inside Atlassian when invoked by a user. All demo organizations, candidates, and interviewers are 100% fictional. The demo video audio combines local offline English voiceover synthesized with the open-source Kokoro-82M TTS model (Apache-2.0) via kokoro-onnx (MIT), royalty-free procedural BGM/SFX with voiceover ducking, and synced captions; no paid or online audio/TTS service was used. Screenshots in `docs/screens/` come from the same fictional-data production demo.

## License

MIT — see [LICENSE](./LICENSE).
