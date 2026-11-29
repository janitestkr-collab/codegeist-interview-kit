# Interview Loop Kit (Atlassian Forge App)

Structured interview kits, evidence-quality audits, and human-accountable hiring decision workflows built on **Atlassian Forge (`nodejs24.x`)** for **Codegeist 2026** (Category: **Apps for Business Teams**; Primary Bonus Track: **Best Agents — Rovo**; additional `rovo:mcp` + `SKILL.md` compatibility).

- **Live Demo Video (existing v2.0.0 submission):** `https://youtu.be/ztC7sJyIpi4` *(refresh planned for final v3 release)*
- **Forge Installation Link (Production v2.0.0, Jira & Confluence):** [Install Interview Loop Kit](https://developer.atlassian.com/console/install/538f857b-bca0-4b20-b250-deea853c2eb9?signature=AYABeCpd%2FVrMS%2Fx8%2B8B4yDRbPvIAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucB2kCOxyYCLi%2FpDTGYdRsovAAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDJlTlauYjUjlGBtZQwIBEIA7NMrufjO7fsp7xw2xilq8ZrCSiBUqRNYW3Qs2meLO8zRluuQ5Aa6jNJAmnnx8zogsrNdsFfaSDENVAecAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgFSiTH5jqohEEliJ6VNPCTwAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMInA5CnT8X1CB2TM1AgEQgDuuSJjwQCjHXbPa9Cf32TZSPYyxrMrPR%2F5QYQkzZsHdwS2Iaxm2onSoEjQpRFBRuZsfSCOMVq9nJ%2BZaswAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAbHZpA9cuchzIKqFwgRmvFkAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAxamqUacjV16SR5LUkCARCAOwd5Gr7ovMod%2BsAaHIi5uEGOASs5epoBk0gfqTRBisT6ILeKzymL02VWTNH8EPWAQmb4lnRnmm311HJnAgAAAAAMAAAQAAAAAAAAAAAAAAAAAEWez6MJEjNUUzK4m2VGs2f%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADJ9Bedl8f1ApYQhQJRMD4gBlVV8zSl9mtBtPd3Z41yzPq%2Fnf%2FJCqhIzYtZovn7Z6adjAnXxepKW6XVaMATzUQVdFdA%3D&product=jira&product=confluence)
- **Source Repository:** `https://github.com/janitestkr-collab/codegeist-interview-kit`
- **License:** [MIT](./LICENSE) · **Privacy Policy:** [PRIVACY.md](./PRIVACY.md) · **Changelog:** [CHANGELOG.md](./CHANGELOG.md) · **MCP Skill Reference:** [SKILL.md](./SKILL.md)

---

## Why We Built It

Small clinics (pediatric, dental, family care), childcare centres, and lean business teams often coordinate hiring directly in Confluence and Jira without a dedicated ATS. Ad-hoc interview questions and subjective debrief notes (*"seemed nice"*, *"good energy"*, *"natural fit"*) can let key job competencies go unscored, hide interviewer score disagreements, or lead to protected-characteristic commentary.

## What It Does (Development v3.3.0)

1. **Dynamic JD Parsing, 12-Competency Business Catalog & Custom Competencies (`kitEngine.js`):**
   - Reads a Confluence job description page (or Jira issue description) under the invoking user's permissions (`api.asUser()`) and re-verifies Confluence JD read access on every read, memo analysis, task creation, and publish so users without source page access cannot view cached JD derivatives.
   - Selects 4 role-grounded competencies from a **12-competency catalog** spanning healthcare/childcare and general Business Teams (*Sales, Marketing, HR/People Ops, Finance/Compliance, Support/SLA, Stakeholder/Project*), prioritizing any user-authored `Custom Competencies` table or bullet list in the JD.
   - Detects JD tools/standards and schedule requirements, attaches a **JD-Anchored Probe** to each competency (short JDs may reuse highlights if fewer than 4 distinct bullets exist), generates 2 STAR behavioural questions with follow-ups, a 1–4 anchored scoring rubric, and a 6-category **Do Not Ask** reference guardrail table. Minimizes KVS storage by omitting raw JD `excerpt` text and candidate-bearing Jira issue summaries from `kit:<issueKey>`.
2. **Live Caller-Scoped Evidence Matrix, Quality Flags & Content-Stable Evidence Fingerprint (`feedbackEngine.js`):**
   - Paginates through Jira candidate comments (up to 500 comments, reporting only the analyzed unrestricted comment count when truncated and blocking `PROCEED_TO_OFFER`), excludes role/group-restricted Jira comments (`comment.visibility`) from shared analysis/exports, and tracks app-created comment IDs (with canonical line-0 fallback).
   - **Live computation (zero cached quotes/names in KVS):** Memo quotes, scores, and draft text are computed live per caller from currently visible unrestricted Jira comments (storing only non-PII `memo-meta:<issueKey>` `{ generatedAt, evidenceFingerprint }` in KVS), so comment edits, visibility restrictions, or deletions take effect immediately on live views and newly generated exports. *(Optionally posting a Jira draft comment creates a static point-in-time Jira comment snapshot, clearly disclosed in the UI.)*
   - Groups concrete observable quotes by competency, flags subjective clichés lacking observable evidence with coaching prompts, flags missing competency scores, detects 2+ point score splits (keyed by Jira `authorAccountId` for ordinary comments or explicit `Interviewer:` headers for structured notes), and flags explicit protected-characteristic phrase matches.
   - Computes a **content-stable SHA-256 `evidenceFingerprint`** over meaningful kit inputs (role, setting, source type/ref, competency questions & rubrics — independent of kit refresh timestamps) and unrestricted comments so refreshing an unchanged kit preserves the exact same fingerprint, approvals bind strictly to reviewed content, and **every live surface** (Issue Panel, Hiring Loop Hub, `get-interview-kit`) flips immediately to `Re-Review Required` when evidence changes.
3. **Project Hiring Pipeline Hub (`jira:projectPage`), 1-Click Demo Loader & Admin Privacy Cleanup:**
   - Scans the latest 50 project issues (including `subtasks` and `issuelinks` for fallback tasks), filters out non-hiring project issues by default, displays KPI cards (*Total Candidates*, *Kits Ready*, *Calibration Splits*, *Bias/Evidence Warnings*, *Human Reviewed*), and checks live evidence freshness.
   - Includes a confirmation-modal-gated 1-click **Load Fictional Demo Loop** button (zero CLI/external calls) that seeds 3 fictional candidates (*Priya Nair* missing score, *Jordan Alvarez* 2/4 vs 4/4 calibration split, *Sam Rivera* high-severity bias mention) and recovers missing comments on sequential reruns.
   - Includes **Project Administrator Privacy Cleanup UI** in both **Hiring Loop Hub** (project-wide up to 50 recent issues) and **Issue Panel Tab 3** (single issue) to anonymize a target `accountId` → `ERASED_USER`, clear legacy cached `reviewerName`, and purge pre-v3 legacy `memo:<issueKey>` entries using strongly consistent direct keys (`decision-index:`, `memo-meta:`) in addition to prefix queries.
4. **Bidirectional Jira ↔ Confluence Workflow (`confluence:contentAction` + Tasks + Fail-Closed Publishing):**
   - **Confluence Entry:** From any Confluence JD page (`••• → Apps → Start Hiring Loop in Jira`), creates a linked Jira candidate issue whose kit auto-initializes in Jira storage on first open (Jira-canonical storage across separate product installations). If the first opener lacks Confluence JD access, a temporary fallback kit records `pendingConfluenceJdId` so the next authorized Confluence viewer automatically retries and upgrades the kit.
   - **Role-Based Interview Tasks:** 1-click creation of 4 Jira sub-tasks (with `Task` + `Relates` link fallback restored via `issuelinks` across Panel and Hub; idempotent on sequential reruns). For Confluence-sourced kits, custom competencies **never** copy user-authored custom names, owners, descriptions, `lookFor` criteria, or JD excerpts into Jira tasks—emitting only standardized generic prompts (`Custom Competency #N`) plus the access-controlled Confluence Page ID link; fallback Tasks and Confluence-sourced tasks omit parent candidate summaries.
   - **Fail-Closed Confluence Publishing:** Publishes Interview Kits and point-in-time Decision Briefs (titled `Hiring Decision Brief (<issueKey>)`, omitting candidate personal names from page titles and KVS `published:<issueKey>`) only into an explicitly selected Confluence space and optional restricted parent page. Within the same space on an app-owned page, aborts without mutating or creating pages if the existing page cannot be verified (`404`/`403`/error) or if the selected parent page differs from the existing page's parent; selecting a different space or encountering an ownership mismatch preserves the old page and creates a new page.
5. **Single-Atomic-Write Human Governance & Read-Only Legacy Continuity:**
   - Auto-decisions are permanently disabled in the decision-recording flow.
   - Server enforces caller authentication, Jira `EDIT_ISSUES` + (`TRANSITION_ISSUES` or `ADMINISTER_PROJECTS`) permissions for hiring decisions, non-spoofable signer resolution (`/rest/api/3/myself`, falling back to `/rest/api/3/user` and authenticated `context.accountId`), mandatory `expectedMemoFingerprint`, strict decision allowlists, and an explicit accountability checkbox (auto-reset on memo changes) before `PROCEED_TO_OFFER` when flags remain unresolved.
   - Writes **one immutable decision per `(issueKey, evidenceFingerprint)`** at `decision:<issueKey>:<evidenceFingerprint>` via a single `kvs.set(..., { keyPolicy: 'FAIL_IF_EXISTS' })` call (plus a non-authoritative `decision-index:<issueKey>` read hint so prior decisions stay immediately visible under query lag) — identical concurrent retries and post-503 retries converge deterministically on the exact single record (`idempotentReplay: true`), while recording a new decision round requires changed JD/comment evidence (`fp2`). Writes **zero** Jira entity properties; normal reads/writes treat pre-v3 legacy KVS keys and Jira properties strictly read-only with distinct legacy provenance labels (`Legacy Self-Entered Name (Unverified Pre-v3)` / `legacy-v2-jira-property-readonly`), surfacing `legacyPropertyReadError` even when a preserved reference exists.
6. **Rovo Agent (`rovo:agent`), Atlassian MCP (`rovo:mcp` + `app.rovo`) & Runs on Atlassian:**
   - Exposes `build-interview-kit`, `analyze-candidate-feedback`, and `get-interview-kit` to Rovo Agent and `rovo:mcp` (including `app.rovo` metadata for 2027-01-05 compliance).
   - **Data Boundary:** The app makes zero direct calls to third-party APIs and stores app data in Forge KVS and Jira/Confluence (verified **Runs on Atlassian** eligible). Atlassian Rovo and any external MCP clients remain subject to their respective data-handling terms and plan/credit availability.

### Decision Record State Machine (`v3.3.0`)

```mermaid
stateDiagram-v2
    [*] --> NO_MEMO: Kit built (kit:<issueKey>; no excerpt/candidate summary)
    NO_MEMO --> DRAFT_CURRENT: Analyze Feedback (saves memo-meta:<issueKey> content-stable fp1)
    DRAFT_CURRENT --> DECISION_RECORDED: Single atomic FAIL_IF_EXISTS on decision:<issueKey>:<fp1> (+ decision-index hint)
    DECISION_RECORDED --> DECISION_RECORDED: Same request retry / slow race -> KEY_ALREADY_EXISTS + matching requestHash -> idempotentReplay (1 record)
    DECISION_RECORDED --> REJECTED_CONFLICT: Different decision on same fp1 (even after no-op kit refresh) -> alreadyDecidedForEvidence
    DECISION_RECORDED --> STALE_REQUIRES_REREVIEW: Changed JD content or comment changes live fp -> fp2 (decision-index keeps prior decision visible)
    STALE_REQUIRES_REREVIEW --> DRAFT_CURRENT_V2: Re-Analyze Feedback (updates memo-meta fp2)
    DRAFT_CURRENT_V2 --> DECISION_RECORDED_V2: Single atomic FAIL_IF_EXISTS on decision:<issueKey>:<fp2> (fp1 stays immutable)
```

---

## Architecture

- `manifest.yml` — Forge manifest (`nodejs24.x`, `jira:issuePanel`, `jira:projectPage`, `confluence:contentAction`, `rovo:agent`, `rovo:mcp`, `app.rovo`, 3 shared `action` modules, 7 minimal scopes, zero external egress).
- `src/domain/kitEngine.js` — Pure 12-competency catalog, dynamic JD parser, Confluence Custom Competencies parser, and Do-Not-Ask reference table.
- `src/domain/feedbackEngine.js` — Pure evidence vs. vague-impression analyzer, distinct-interviewer calibration split detector, content-stable SHA-256 evidence fingerprinting, and strict governance gate.
- `src/domain/confluenceFormatter.js` — XML-escaped Confluence storage XHTML builders with ownership markers, generic custom-competency task guards, and PII minimization.
- `src/domain/demoSeedData.js` — Shared 100% fictional 3-candidate demo dataset.
- `src/services/atlassianService.js` — User-scoped (`api.asUser()`) Jira v3 & Confluence v2 client, `/rest/api/3/mypermissions` checks, paginated comment fetcher, single-atomic-write KVS decisions (`FAIL_IF_EXISTS` + `decision-index:` read acceleration), zero Jira entity property writes (read-only legacy property inspection with explicit HTTP status), fail-closed Confluence publisher, and strongly-consistent Admin privacy cleanup + legacy `memo:` purge.
- `src/index.js` — Auth-hardened Forge resolvers (`panelHandler`, `hubHandler`, `confluenceActionHandler`) and shared Rovo/MCP action handlers.
- `src/frontend/` — Native UI Kit v12 frontends (`index.jsx`, `projectHub.jsx`, `confluenceAction.jsx`) including Issue- and Project-level Admin Privacy Cleanup controls.
- `test/engines.test.mjs` & `test/resolvers.test.mjs` — **42 automated offline Node unit tests** (`api.asUser()`-only mock) including a 32-combination property-based fault-injection matrix (503-before, 503-after, 450ms slow-write race, 5x concurrency, stale KVS queries, read-only legacy v2 properties), live-only memo visibility (public→restricted & deletion), Confluence custom-competency zero-leak task guards, content-stable fingerprint & `decision-index:` lag tests, retryable Confluence auto-init, fail-closed Confluence parent/404 checks, and Issue/Project Admin privacy cleanup + legacy `memo:` purge.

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

## Known Limits

- Core kit generation and feedback analysis run deterministically inside Forge Node.js (zero external LLM APIs). Results reflect the verified 12-competency catalog, keyword/rule heuristics, and any user-authored `Custom Competencies` section; bias rules detect explicit protected-characteristic mentions rather than guaranteeing bias elimination or hiring outcome gains.
- All core workflows (Issue Panel, Hiring Loop Hub, Confluence entry/publishing, role-based tasks, governance gate, atomic audit trail) work **without Rovo**. Interactive Rovo Chat availability and usage limits depend on the target Atlassian site's plan/credits.
- `rovo:mcp` passes `forge lint`, deployment, and installation; live invocation from an external third-party MCP client has not been tested end-to-end.

---

## AI & Tooling Disclosure

This project was planned, coded, tested, deployed, verified, and documented largely by AI agents (Anthropic Claude coordinator, Google Gemini implementation worker, and OpenAI Codex independent auditor) running on the entrant's computer under the entrant's accounts and instructions. The entrant decided to enter Codegeist 2026 and approved the Atlassian Forge developer terms within the free tier. At runtime, the app makes zero external LLM calls; Atlassian Rovo orchestration runs natively inside Atlassian when invoked by a user. All demo organizations, candidates, and interviewers are 100% fictional.

## License

MIT — see [LICENSE](./LICENSE).
