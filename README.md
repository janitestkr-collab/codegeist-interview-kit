# Interview Loop Kit

**A hiring panel put a candidate on hold. Then a missing score arrived. Interview Loop Kit keeps the original decision and flags it for review in Jira.**

Built on **Atlassian Forge (`nodejs24.x`)** for **Codegeist 2026** (*Apps for Business Teams*; Bonus Track: *Best Agents — Rovo*, with `rovo:mcp` + `SKILL.md` compatibility). Turn Confluence job descriptions into competency-anchored interview kits, audit live Jira interviewer comments for missing scores, calibration splits, and vague clichés, and record version-bound human decisions with **zero direct third-party API calls** and **zero Rovo dependency** for core workflows.

- **Install on Jira & Confluence (Production `3.1.0`, Runs on Atlassian Eligible):** [Install Interview Loop Kit](https://developer.atlassian.com/console/install/538f857b-bca0-4b20-b250-deea853c2eb9?signature=AYABeCpd%2FVrMS%2Fx8%2B8B4yDRbPvIAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucB2kCOxyYCLi%2FpDTGYdRsovAAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDJlTlauYjUjlGBtZQwIBEIA7NMrufjO7fsp7xw2xilq8ZrCSiBUqRNYW3Qs2meLO8zRluuQ5Aa6jNJAmnnx8zogsrNdsFfaSDENVAecAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgFSiTH5jqohEEliJ6VNPCTwAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMInA5CnT8X1CB2TM1AgEQgDuuSJjwQCjHXbPa9Cf32TZSPYyxrMrPR%2F5QYQkzZsHdwS2Iaxm2onSoEjQpRFBRuZsfSCOMVq9nJ%2BZaswAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAbHZpA9cuchzIKqFwgRmvFkAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAxamqUacjV16SR5LUkCARCAOwd5Gr7ovMod%2BsAaHIi5uEGOASs5epoBk0gfqTRBisT6ILeKzymL02VWTNH8EPWAQmb4lnRnmm311HJnAgAAAAAMAAAQAAAAAAAAAAAAAAAAAEWez6MJEjNUUzK4m2VGs2f%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADJ9Bedl8f1ApYQhQJRMD4gBlVV8zSl9mtBtPd3Z41yzPq%2Fnf%2FJCqhIzYtZovn7Z6adjAnXxepKW6XVaMATzUQVdFdA%3D&product=jira&product=confluence)
- **Watch Demo Walkthrough (2:59, edited walkthrough using live Production `3.1.0` captures, captions in `demo-v6.en.srt`):** https://youtu.be/9U8k0OHRqRk — jump directly to [1:56 calibration split](https://youtu.be/9U8k0OHRqRk?t=116) · [2:05 bias risk flag](https://youtu.be/9U8k0OHRqRk?t=125) · [2:15 offer approval gate](https://youtu.be/9U8k0OHRqRk?t=135)
- **Interactive Showcase & 10-Second Revert Proof:** https://janitestkr-collab.github.io/codegeist-interview-kit/#revert ([Full Showcase](https://janitestkr-collab.github.io/codegeist-interview-kit/)) · **Devpost:** https://devpost.com/software/interview-loop-kit
- **Docs:** [DECISION_MODEL.md](./docs/DECISION_MODEL.md) · [SKILL.md](./SKILL.md) · [PRIVACY.md](./PRIVACY.md) · [CHANGELOG.md](./CHANGELOG.md) · [LICENSE](./LICENSE)

---

## Try the hiring loop offline

Open [docs/index.html](./docs/index.html) in a browser and choose **Try the 10-second loop**, or jump directly to [`#revert`](https://janitestkr-collab.github.io/codegeist-interview-kit/#revert) (**Can deleting one comment resurrect an old Offer?**) to test reverting evidence back to fingerprint A while keeping the latest human decision (`Do Not Proceed`, fingerprint B) `STALE` until a human records a new slot (`Follow-up Interview`, history count `3`, `CURRENT`). Add Priya’s score, mark the draft reviewed and split the panel to see the review expire. Resolve Jordan’s split or correct Sam’s note, then compare the redacted drafts. Check a practice question separately against the kit’s six guardrails.

The sandbox and `#revert` replay use fictional data and make no requests (zero auto-decision, zero writes). Run `node scripts/build-sandbox.mjs` after changing the demo, guardrails, decision model, or feedback engine. It regenerates all 16 evidence combinations, their minimized drafts, and the `#revert` proof snapshots from `orderDecisionHistory()` and `deriveDecisionView()`. Local review never posts a comment or records a hiring decision. The screenshots and install link refer to frozen Production 3.1.0.

### Demo Video & Version Errata (`demo-v6` · Production `3.1.0` Frozen vs Audited `3.2` Source)

| Timestamp | Video / Capture Reference | Clarification |
| --- | --- | --- |
| `00:26` | Hiring Loop Hub Demo Seeder & Screen `02` | Jira-only creates three issues. A JD needs a selected space. |
| `02:34` | Offline test count narration (cue `#33`) | The demo reports 83 tests. The audited 3.2 source passed 88. |
| `02:40` | Rovo Analyze draft posting (cue `#34`) | A blocked post returns a null comment ID. Draft text can still be present. |

> **Unified Errata:** Jira-only creates three issues. A JD needs a selected space. The demo reports 83 tests. The audited 3.2 source passed 88. A blocked post returns a null comment ID. Draft text can still be present.

## 60-Second Judge Quickstart (After Install — No CLI, No Rovo Required)

1. **Install on Both Products & Check Permissions:** Install using the link above on **both Jira and Confluence on the same Cloud site** (allow extra time for Atlassian access prompts). Use a private test Jira project with **Browse Projects**, **Create Issues**, **Edit Issues**, and **Add Comments**. To record a human decision, you also need **Transition Issues** or **Administer Projects**.
2. **Load the Fictional Demo Loop (60 Seconds After Install):** Open **Hiring Loop Hub** from Jira project navigation → **Seed Demo Loop** → select **Jira descriptions only** (skips the Confluence sample page) or a writable Confluence space. Inspect the three fictional candidates across the 4-tab issue panel (**Overview** / **Interview Kit** / **Feedback** / **Decision Memo**):
   - **Priya Nair** — 1 missing competency score + 2 advisory vague notes (*"seemed nice"*)
   - **Jordan Alvarez** — 2/4 vs 4/4 interviewer calibration split
   - **Sam Rivera** — high-severity protected-characteristic risk flag + locked offer approval gate
3. **Trigger Live `Re-Review Required` Invalidation (10-Second Interactive Check):** *(Hands-on check not shown live in the 2:59 video; previously published Confluence Decision Briefs remain point-in-time snapshots.)*
   - In a fresh fictional demo loop in your private test project, open **Priya Nair** → **Decision Memo** tab. Choose **Hold — Gather Missing Evidence**, enter `Verify scheduling evidence before a decision.`, and click **Approve & Record Human Decision**. *(Without Transition/Admin permissions, observe Jordan and Sam plus the 2:59 video.)*
   - Add this single Jira comment with **no role or group restriction**:
     ```text
     Scheduling, Documentation & Detail Accuracy (3/4): Rebuilt the appointment list and corrected two double bookings.
     ```
   - Reload the Issue Panel and refresh **Hiring Loop Hub**. Priya's missing score clears (`1 → 0`), and **both views flip to `Re-Review Required` while preserving the prior Hold**.
4. **Optional Rovo Read-Only Check (`Get` Action):** On a Rovo-enabled site, run this in a fresh **Interview Kit Builder** chat **before** Step 3 using Priya's real issue key *(do not send the panel button's default prompt for a read-only check — that prompt also asks for Build and Analyze)*:
   ```text
   Use only get-interview-kit for [PRIYA-ISSUE-KEY]. Report the missing score count, vague note count and human decision status. Do not build, update, post, approve or recommend a hiring outcome.
   ```
   - **Expected resolver state** *(live Rovo agent tool choice and wording depend on the target site's Rovo runtime)*: before Step 3 → `1` missing score, `2` vague notes, `DRAFT_PENDING_HUMAN_APPROVAL`; after Step 3 → `0` missing scores, `2` vague notes, `STALE_REQUIRES_REREVIEW_PRIOR_HOLD_MORE_EVIDENCE`.
   - **Action boundaries:** `build-interview-kit` (`CREATE`), `analyze-candidate-feedback` (`UPDATE`), `get-interview-kit` (`GET`), and **0 automated approval tools**. In this source revision, Analyze with `issueKey` first. Show the human the returned `draftMemoText` and `evidenceFingerprint`. Only after explicit confirmation, request `postDraftComment: true` with that fingerprint as `reviewedMemoFingerprint`. If Rovo prompts for billing or permissions, stop and use the Jira panel.
   - **Analyze posting contract (source revision).** The flag defaults to false. Only the boolean `true` requests a post. A missing or stale `reviewedMemoFingerprint`, outdated kit, incomplete evidence or unavailable decision history blocks posting. The result can still include `draftMemoText` with `draftCommentBlocked: true` and `postedCommentId: null`. Check Jira comment permissions, the returned ID and any error before reporting success. The fingerprint identifies a version. Human confirmation is a separate step.

---

## Top 3 Verifiable Proofs

1. **Zero Direct Third-Party Egress (`Runs on Atlassian` Eligible):** Forge `nodejs24.x` (`256 MB`), native UI Kit v12, **7 minimal scopes** (6 `api.asUser()` Jira/Confluence scopes + `storage:app`), **0 `permissions.external`**, **0 webtriggers**, and **0 third-party APIs**.
2. **One Shared Decision Model Across All 4 Surfaces (`readCurrentDecisionView`):** Issue Panel, Hiring Loop Hub, Rovo/MCP actions, and newly published Confluence Decision Briefs read the exact same latest-slot append-only log (`FAIL_IF_EXISTS`) against a criteria- and comment-bound SHA-256 `evidenceFingerprint`. Reverted evidence can never resurrect an older offer.
3. **90 offline tests in Node 24.** The audited 3.2 source passed 88 tests (83 core audit, resolver, domain, publishing, and redaction tests plus 5 seeding, guardrail layout, Rovo contract, question rewrite, and sandbox parity tests), and 2 additional tests verify `#revert` 4-surface parity and non-resurrection.

---

## Core Capabilities

- **Structured JD Rubrics & Guardrails (`kitEngine.js`):** Parses Confluence or Jira job descriptions strictly as the caller (`api.asUser()`), prioritizing up to 4 JD `Custom Competencies` and filling remaining slots from a **12-competency catalog** spanning healthcare/childcare and general Business Teams (*Sales, Marketing, HR/People Ops, Finance/Compliance, Support/SLA, Stakeholder/Project*). Outputs 2 STAR questions + follow-ups, a 1–4 scoring rubric, a 6-category **Do Not Ask** table, and 4 role-based Jira sub-tasks (with `Task` + `Relates` fallback and title-free `Custom Competency #N [CC-XXXXXXXX]` references).
- **Live Caller-Scoped Evidence Audit (`feedbackEngine.js` & `Hiring Loop Hub`):** Recomputes candidate memos live per caller from visible unrestricted Jira comments (storing only non-PII `memo-meta:<issueKey>` in KVS). Flags missing scores, vague clichés, 2+ point calibration splits across distinct interviewer labels (one Jira account can seed multiple interviewer labels in demo mode), and explicit protected-characteristic phrases. Hub compares up to 50 recent visible issues.
- **Bidirectional Confluence Workflow & Fail-Closed Publishing (`confluenceFormatter.js`):** Launch candidate loops directly from any Confluence JD (`••• → Apps → Start Hiring Loop in Jira`) without copying the JD title into Jira summaries. Publish Interview Kits and Decision Briefs (`Hiring Decision Brief (<issueKey>)`, numbered `Panelist #1` labels) only into an explicitly selected space and optional restricted parent page, aborting if an existing app-owned page cannot be verified or its parent differs.
- **Human decisions and draft comments.** Recording a decision requires `Browse ∧ Edit ∧ (Transition ∨ Admin)`, signer verification via `/rest/api/3/myself` and the current `expectedMemoFingerprint`. Unresolved flags require explicit acknowledgment before `PROCEED_TO_OFFER`. For draft comments, the Jira panel asks for confirmation and Rovo/MCP uses two Analyze calls. Both posting paths check the reviewed fingerprint against the last analysis and current evidence.
- **Privacy and cleanup.** Jira drafts omit restricted Confluence titles, custom rubric names and raw quotes. The app redacts email addresses from kit and rationale text. Since development release `v3.2.0`, it reads legacy Jira entity properties with provenance labels and writes none. Project Admin Privacy Cleanup replaces account IDs with `ERASED_USER` and reports `FAILED_UNAVAILABLE` during outages.

### Decision State Machine (Production `3.1.0` — Full Contract in [docs/DECISION_MODEL.md](./docs/DECISION_MODEL.md))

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

- `manifest.yml` — Forge manifest (`nodejs24.x`, `jira:issuePanel`, `jira:projectPage`, `confluence:contentAction`, `rovo:agent`, `rovo:mcp`, `app.rovo`, 3 shared `action` modules, 7 minimal scopes, 0 external egress).
- `src/domain/` — Pure no-network domain engines: `kitEngine.js` (JD parser, 12-competency catalog, Do-Not-Ask table), `feedbackEngine.js` (evidence matrix, calibration splits, SHA-256 `evidenceFingerprint`), `confluenceFormatter.js` (XHTML builders, custom-competency guards), `decisionModel.js` (unified state machine), `demoSeedData.js` (100% fictional 3-candidate dataset).
- `src/services/atlassianService.js` — Caller-scoped (`api.asUser()`) Jira v3 & Confluence v2 client, permission checks, paginated comments, email-stripped KVS persistence, append-only decision log (`decision:<issueKey>:log-NNNNNN` + `decision-head:<issueKey>`), and fail-closed publishing.
- `src/index.js` & `src/frontend/` — Auth-hardened Forge resolvers, shared Rovo/MCP action handlers, and native UI Kit v12 frontends (`index.jsx` with 4-tab **Overview / Interview Kit / Feedback / Decision Memo** layout, `projectHub.jsx`, `confluenceAction.jsx`).
- `test/` — **90 offline Node tests**, including the 32-case concurrency/fault matrix and 4-surface `#revert` parity tests.

---

## Local Test & Deploy from Source

```bash
# Offline automated test suite
npm install
npm test
node scripts/seed-demo.mjs --dry-run

# Deploy from source (run forge register first to replace app.id in manifest.yml)
forge register "Interview Loop Kit"
forge lint
forge deploy -e development --non-interactive
forge install --product Jira --site <your-site>.atlassian.net -e development --confirm-scopes --non-interactive
forge install --product Confluence --site <your-site>.atlassian.net -e development --confirm-scopes --non-interactive
```

---

## Scope & Disclosures

- **Scope:** Hiring Loop Hub and Project Privacy Cleanup scan the latest 50 Jira issues; comment pagination caps at 500 comments (truncation blocks `PROCEED_TO_OFFER`); the **Decision Memo** tab displays the latest decision and any legacy reference while the resolver can load up to 100 log entries. Deterministic coaching assists human judgment without claiming bias elimination or legal compliance; the append-only KVS log provides operational accountability rather than an immutable legal archive, and concurrency/outage behavior was verified against offline in-memory mocks. Published Confluence briefs and optional fingerprint-gated Jira draft comments remain point-in-time snapshots; optional Rovo/MCP depends on site plan/credits and exposes zero automated approval tools, and fresh third-party installs or external MCP clients remain unverified end-to-end.
- **AI & Media Disclosure:** Planned, coded, tested, deployed, verified, and documented largely by AI agents (Anthropic Claude, Google Gemini, OpenAI Codex) on the entrant's machine under the entrant's accounts and Forge free tier; runtime core makes zero external LLM calls. All demo organizations, candidates, and interviewers are 100% fictional (`docs/screens/` contains 14 live Production `3.1.0` captures at `1440×900` from the same fictional-data demo). The 2:59 edited walkthrough (`demo-v6.mp4` + `demo-v6.en.srt`) uses offline **Kokoro-82M** (Apache-2.0) via `kokoro-onnx` (MIT) English voiceover, royalty-free procedural BGM/SFX, and synced captions.
- **License:** MIT — see [LICENSE](./LICENSE).
