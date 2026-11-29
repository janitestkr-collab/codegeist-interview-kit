# Interview Loop Kit (Atlassian Forge App)

Structured interview kits, evidence-quality audits, and human-accountable hiring decision workflows built on **Atlassian Forge (`nodejs24.x`)** for **Codegeist 2026** (Category: **Apps for Business Teams**; Primary Bonus Track: **Best Agents — Rovo**; additional `rovo:mcp` + `SKILL.md` compatibility).

- **Live Demo Video (existing v2.0.0 submission):** `https://youtu.be/ztC7sJyIpi4` *(refresh planned for final v3 release)*
- **Forge Installation Link (Production v2.0.0, Jira & Confluence):** [Install Interview Loop Kit](https://developer.atlassian.com/console/install/538f857b-bca0-4b20-b250-deea853c2eb9?signature=AYABeCpd%2FVrMS%2Fx8%2B8B4yDRbPvIAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucB2kCOxyYCLi%2FpDTGYdRsovAAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDJlTlauYjUjlGBtZQwIBEIA7NMrufjO7fsp7xw2xilq8ZrCSiBUqRNYW3Qs2meLO8zRluuQ5Aa6jNJAmnnx8zogsrNdsFfaSDENVAecAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgFSiTH5jqohEEliJ6VNPCTwAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMInA5CnT8X1CB2TM1AgEQgDuuSJjwQCjHXbPa9Cf32TZSPYyxrMrPR%2F5QYQkzZsHdwS2Iaxm2onSoEjQpRFBRuZsfSCOMVq9nJ%2BZaswAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAbHZpA9cuchzIKqFwgRmvFkAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAxamqUacjV16SR5LUkCARCAOwd5Gr7ovMod%2BsAaHIi5uEGOASs5epoBk0gfqTRBisT6ILeKzymL02VWTNH8EPWAQmb4lnRnmm311HJnAgAAAAAMAAAQAAAAAAAAAAAAAAAAAEWez6MJEjNUUzK4m2VGs2f%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADJ9Bedl8f1ApYQhQJRMD4gBlVV8zSl9mtBtPd3Z41yzPq%2Fnf%2FJCqhIzYtZovn7Z6adjAnXxepKW6XVaMATzUQVdFdA%3D&product=jira&product=confluence)
- **Source Repository:** `https://github.com/janitestkr-collab/codegeist-interview-kit`
- **License:** [MIT](./LICENSE) · **Privacy Policy:** [PRIVACY.md](./PRIVACY.md) · **Changelog:** [CHANGELOG.md](./CHANGELOG.md) · **MCP Skill Reference:** [SKILL.md](./SKILL.md)

---

## Why We Built It

Small clinics (pediatric, dental, family care), childcare centres, and lean business teams often coordinate hiring directly in Confluence and Jira without a dedicated ATS. Ad-hoc interview questions and subjective debrief notes (*"seemed nice"*, *"good energy"*, *"natural fit"*) can let key job competencies go unscored, hide interviewer score disagreements, or lead to protected-characteristic commentary.

## What It Does (Development v3.2.0)

1. **Dynamic JD Parsing, 12-Competency Business Catalog & Custom Competencies (`kitEngine.js`):**
   - Reads a Confluence job description page (or Jira issue description) under the invoking user's permissions (`api.asUser()`) and re-verifies Confluence JD read access on every read, memo analysis, task creation, and publish so users without source page access cannot view cached JD derivatives.
   - Selects 4 role-grounded competencies from a **12-competency catalog** spanning healthcare/childcare and general Business Teams (*Sales, Marketing, HR/People Ops, Finance/Compliance, Support/SLA, Stakeholder/Project*), prioritizing any user-authored `Custom Competencies` table or bullet list in the JD.
   - Detects JD tools/standards and schedule requirements, attaches a **JD-Anchored Probe** to each competency (short JDs may reuse highlights if fewer than 4 distinct bullets exist), generates 2 STAR behavioural questions with follow-ups, a 1–4 anchored scoring rubric, and a 6-category **Do Not Ask** reference guardrail table.
2. **Live Caller-Scoped Evidence Matrix, Quality Flags & Version-Bound Draft Memo (`feedbackEngine.js`):**
   - Paginates through Jira candidate comments (up to 500 comments, blocking `PROCEED_TO_OFFER` when truncated), excludes role/group-restricted Jira comments (`comment.visibility`) from shared analysis/exports, and tracks app-created comment IDs (with canonical line-0 fallback).
   - **Live computation (zero cached quotes/names in KVS):** Memo quotes, scores, and draft text are computed live per caller from currently visible unrestricted Jira comments (storing only non-PII `memo-meta:<issueKey>` `{ generatedAt, evidenceFingerprint }` in KVS), so comment edits, visibility restrictions, or deletions take effect immediately.
   - Groups concrete observable quotes by competency, flags subjective clichés lacking observable evidence with coaching prompts, flags missing competency scores, detects 2+ point score splits (keyed by Jira `authorAccountId` for ordinary comments or explicit `Interviewer:` headers for structured notes), and flags explicit protected-characteristic phrase matches.
   - Computes a SHA-256 `evidenceFingerprint` over the kit and unrestricted comments so approvals bind strictly to reviewed evidence and **every surface** (Issue Panel, Hiring Loop Hub, `get-interview-kit`, and newly published Confluence Decision Briefs) reflects live staleness immediately (`Re-Review Required`).
3. **Project Hiring Pipeline Hub (`jira:projectPage`) & 1-Click Demo Loader:**
   - Scans the latest 50 project issues (including `subtasks` and `issuelinks` for fallback tasks), filters out non-hiring project issues by default, displays KPI cards (*Total Candidates*, *Kits Ready*, *Calibration Splits*, *Bias/Evidence Warnings*, *Human Reviewed*), and checks live evidence freshness.
   - Includes a confirmation-modal-gated 1-click **Load Fictional Demo Loop** button (zero CLI/external calls) that idempotently seeds 3 fictional candidates (*Priya Nair* missing score, *Jordan Alvarez* 2/4 vs 4/4 calibration split, *Sam Rivera* high-severity bias mention) and recovers missing comments on partial reruns.
4. **Bidirectional Jira ↔ Confluence Workflow (`confluence:contentAction` + Tasks + Fail-Closed Publishing):**
   - **Confluence Entry:** From any Confluence JD page (`••• → Apps → Start Hiring Loop in Jira`), creates a linked Jira candidate issue whose kit auto-initializes in Jira storage on first open (Jira-canonical storage across separate product installations).
   - **Role-Based Interview Tasks:** 1-click idempotent creation of 4 Jira sub-tasks (with `Task` + `Relates` link fallback restored via `issuelinks` across Panel and Hub). Confluence-sourced tasks link to the Confluence Page ID instead of copying raw JD excerpts, and fallback linked Tasks omit parent candidate summaries.
   - **Fail-Closed Confluence Publishing:** Publishes Interview Kits and point-in-time Decision Briefs (with live Jira status link) only into an explicitly selected Confluence space and optional restricted parent page. Aborts without mutating or creating pages if the existing page cannot be verified (`404`/`403`/error) or if the selected parent page differs from the existing page's parent.
5. **Single-Atomic-Write Human Governance & Read-Only Legacy Continuity:**
   - Auto-decisions are permanently disabled in the decision-recording flow.
   - Server enforces caller authentication, Jira `EDIT_ISSUES` + (`TRANSITION_ISSUES` or `ADMINISTER_PROJECTS`) permissions for hiring decisions, non-spoofable signer resolution (`/rest/api/3/myself`, falling back to `/rest/api/3/user` and authenticated `context.accountId`), mandatory `expectedMemoFingerprint`, strict decision allowlists, and an explicit accountability checkbox (auto-reset on memo changes) before `PROCEED_TO_OFFER` when flags remain unresolved.
   - Writes **one immutable decision per `(issueKey, evidenceFingerprint)`** at `decision:<issueKey>:<evidenceFingerprint>` via a single `kvs.set(..., { keyPolicy: 'FAIL_IF_EXISTS' })` call — identical concurrent retries and post-503 retries converge deterministically on the exact single record (`idempotentReplay: true`), while recording a new decision round requires new debrief evidence (`fp2`). Writes **zero** Jira entity properties; pre-v3 legacy KVS keys and Jira properties are read strictly read-only alongside new records. Includes a Project Admin `anonymizeApproverAccount` privacy action.
6. **Rovo Agent (`rovo:agent`), Atlassian MCP (`rovo:mcp` + `app.rovo`) & Runs on Atlassian:**
   - Exposes `build-interview-kit`, `analyze-candidate-feedback`, and `get-interview-kit` to Rovo Agent and `rovo:mcp` (including `app.rovo` metadata for 2027-01-05 compliance).
   - **Data Boundary:** The app makes zero direct calls to third-party APIs and stores app data in Forge KVS and Jira/Confluence (verified **Runs on Atlassian** eligible). Atlassian Rovo and any external MCP clients remain subject to their respective data-handling terms and plan/credit availability.

### Decision Record State Machine (`v3.2.0`)

```mermaid
stateDiagram-v2
    [*] --> NO_MEMO: Kit built (kit:<issueKey>)
    NO_MEMO --> DRAFT_CURRENT: Analyze Feedback (saves memo-meta:<issueKey> fp1)
    DRAFT_CURRENT --> DECISION_RECORDED: Single atomic FAIL_IF_EXISTS on decision:<issueKey>:<fp1>
    DECISION_RECORDED --> DECISION_RECORDED: Same request retry / slow race -> KEY_ALREADY_EXISTS + matching requestHash -> idempotentReplay (1 record)
    DECISION_RECORDED --> REJECTED_CONFLICT: Different decision on same fp1 -> alreadyDecidedForEvidence
    DECISION_RECORDED --> STALE_REQUIRES_REREVIEW: New/edited/restricted/deleted comment changes live fp -> fp2
    STALE_REQUIRES_REREVIEW --> DRAFT_CURRENT_V2: Re-Analyze Feedback (updates memo-meta fp2)
    DRAFT_CURRENT_V2 --> DECISION_RECORDED_V2: Single atomic FAIL_IF_EXISTS on decision:<issueKey>:<fp2> (fp1 stays immutable)
```

---

## Architecture

- `manifest.yml` — Forge manifest (`nodejs24.x`, `jira:issuePanel`, `jira:projectPage`, `confluence:contentAction`, `rovo:agent`, `rovo:mcp`, `app.rovo`, 3 shared `action` modules, 7 minimal scopes, zero external egress).
- `src/domain/kitEngine.js` — Pure 12-competency catalog, dynamic JD parser, Confluence Custom Competencies parser, and Do-Not-Ask reference table.
- `src/domain/feedbackEngine.js` — Pure evidence vs. vague-impression analyzer, distinct-interviewer calibration split detector, SHA-256 evidence fingerprinting, and strict governance gate.
- `src/domain/confluenceFormatter.js` — XML-escaped Confluence storage XHTML builders with ownership markers and PII minimization.
- `src/domain/demoSeedData.js` — Shared 100% fictional 3-candidate demo dataset.
- `src/services/atlassianService.js` — User-scoped (`api.asUser()`) Jira v3 & Confluence v2 client, `/rest/api/3/mypermissions` checks, paginated comment fetcher, atomic KVS audit storage (`FAIL_IF_EXISTS` + `transact()`), zero-PII issue property mirrors, and anti-overwrite Confluence publisher.
- `src/index.js` — Auth-hardened Forge resolvers (`panelHandler`, `hubHandler`, `confluenceActionHandler`) and shared Rovo/MCP action handlers.
- `src/frontend/` — Native UI Kit v12 frontends (`index.jsx`, `projectHub.jsx`, `confluenceAction.jsx`).
- `test/engines.test.mjs` & `test/resolvers.test.mjs` — 37 automated offline Node unit tests (`api.asUser()`-only mock) including a 32-combination property-based fault-injection matrix (503-before, 503-after, 450ms slow-write race, 5x concurrency, stale KVS queries, read-only legacy v2 properties), live-only memo visibility (public→restricted & deletion), JD-task source guards, fail-closed Confluence parent/404 checks, and Project Admin account anonymization.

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
