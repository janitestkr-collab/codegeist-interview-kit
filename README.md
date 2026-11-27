# Interview Loop Kit (Atlassian Forge App)

Structured interview kits and evidence-based hiring decision memos built on **Atlassian Forge (`nodejs24.x`)** for **Codegeist 2026** (Category: **Apps for Business Teams**; Bonus Tracks: **Best Agents — Rovo** and **Best App with Atlassian MCP (`rovo:mcp`)**).

- **Live Demo Video:** `<YOUTUBE_DEMO_URL>` *(local copy: `docs/demo.mp4`)*
- **Forge Installation Link (for Judges — Jira & Confluence, Production v2.0.0):** [Install Interview Loop Kit](https://developer.atlassian.com/console/install/538f857b-bca0-4b20-b250-deea853c2eb9?signature=AYABeCpd%2FVrMS%2Fx8%2B8B4yDRbPvIAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucB2kCOxyYCLi%2FpDTGYdRsovAAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDJlTlauYjUjlGBtZQwIBEIA7NMrufjO7fsp7xw2xilq8ZrCSiBUqRNYW3Qs2meLO8zRluuQ5Aa6jNJAmnnx8zogsrNdsFfaSDENVAecAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgFSiTH5jqohEEliJ6VNPCTwAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMInA5CnT8X1CB2TM1AgEQgDuuSJjwQCjHXbPa9Cf32TZSPYyxrMrPR%2F5QYQkzZsHdwS2Iaxm2onSoEjQpRFBRuZsfSCOMVq9nJ%2BZaswAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAbHZpA9cuchzIKqFwgRmvFkAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAxamqUacjV16SR5LUkCARCAOwd5Gr7ovMod%2BsAaHIi5uEGOASs5epoBk0gfqTRBisT6ILeKzymL02VWTNH8EPWAQmb4lnRnmm311HJnAgAAAAAMAAAQAAAAAAAAAAAAAAAAAEWez6MJEjNUUzK4m2VGs2f%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADJ9Bedl8f1ApYQhQJRMD4gBlVV8zSl9mtBtPd3Z41yzPq%2Fnf%2FJCqhIzYtZovn7Z6adjAnXxepKW6XVaMATzUQVdFdA%3D&product=jira&product=confluence)
- **Source Repository:** `https://github.com/janitestkr-collab/codegeist-interview-kit` *(local repo prepared; publish when ready)*
- **License:** [MIT](./LICENSE) · **Privacy Policy:** [PRIVACY.md](./PRIVACY.md) · **Changelog:** [CHANGELOG.md](./CHANGELOG.md) · **Third-Party Agent Skill:** [SKILL.md](./SKILL.md)

---

## Why We Built It

Small clinics (pediatric, dental, family care), childcare centres, and lean business teams hire without an enterprise ATS. They often improvise interview questions minutes before a call and debrief from vague notes (*"seemed nice"*, *"good energy"*, *"natural fit"*), which lets critical safety/protocol checks slip through, hides interviewer score disagreements, and risks accidental protected-characteristic questions.

## What It Does

1. **Confluence JD → Structured Interview Kit (`build-interview-kit`):**
   - Reads a Confluence job description page (by ID, title, or linked `Confluence JD Page ID` in a Jira issue) or falls back to the Jira issue description.
   - Generates **4 role-grounded competencies** with suggested interviewer owners, **2 STAR-style behavioural questions with follow-ups per competency**, a **1–4 anchored scoring rubric**, and **6 "Do Not Ask" protected-characteristics guardrails** with safe job-related alternatives.
   - Persists the kit on the Jira hiring issue (`@forge/kvs` + Jira issue property `interview-loop-kit`).
2. **Interviewer Feedback → Evidence Matrix & Draft Decision Memo (`analyze-candidate-feedback`):**
   - Reads Jira candidate comments (ignoring previously posted app draft memos so re-runs stay idempotent).
   - Groups concrete observable quotes by competency, flags **vague judgements without observable evidence** with coaching prompts, flags **missing competency scores**, catches **2+ point interviewer calibration splits**, and flags **protected-characteristic bias mentions**.
   - Drafts a structured decision memo (`status: DRAFT_PENDING_HUMAN_APPROVAL`, `autoDecisionBlocked: true`). **Never auto-decides.**
3. **Native Jira Issue Panel (`jira:issuePanel`, Forge UI Kit v12):**
   - 3-tab Atlassian Design System panel (`1. Interview Kit`, `2. Evidence Table`, `3. Decision Memo & Approval`) with inline structured feedback entry and explicit human hiring manager approval recording reviewer `accountId`, UTC timestamp, and required rationale.
4. **Rovo Agent (`Interview Kit Builder`) & Atlassian MCP (`rovo:mcp`):**
   - **Rovo Agent (`interview-kit-builder`):** Launches directly from the Jira panel (`@forge/bridge` `rovo.open`) or Rovo Chat with confirmation-gated action execution.
   - **Atlassian MCP (`interview-loop-mcp`):** Exposes `build-interview-kit`, `analyze-candidate-feedback`, and `get-interview-kit` via Forge's `rovo:mcp` module, paired with an open-source [SKILL.md](./SKILL.md) for third-party MCP agents.
5. **Privacy & Runs on Atlassian:**
   - Zero `permissions.external`, zero webtriggers, zero third-party LLM APIs. Verified **eligible for the Runs on Atlassian program** (`forge eligibility`, Production `v2.0.0`). See [PRIVACY.md](./PRIVACY.md).

---

## Screenshots (Live Atlassian Cloud Verification — `Clinic Hiring Loop` / Production `v2.0.0`)

| Jira Issue Panel Overview (`HIRE-1`) | Competency Evidence Matrix (`HIRE-1`) |
| --- | --- |
| ![Jira Issue Panel Overview](docs/screens/02-hire1-panel-overview.png) | ![Competency Evidence Matrix](docs/screens/05-hire1-evidence-table.png) |

| Vague Feedback & Missing-Score Flags (`HIRE-1`) | Live Rovo Agent (`Interview Kit Builder` on `HIRE-2`) |
| --- | --- |
| ![Vague Feedback Flags](docs/screens/06-hire1-vague-flags.png) | ![Live Rovo Agent](docs/screens/11-rovo-agent-response.png) |

| Human-in-the-Loop Approval (`HIRE-1`, No Auto-Decision) | 2-Point Calibration Split Detection (`HIRE-2`) |
| --- | --- |
| ![Human Approval Recorded](docs/screens/08-hire1-human-approved.png) | ![Calibration Split Detection](docs/screens/09-hire2-calibration-split.png) |

---

## Architecture

- `manifest.yml` — Forge manifest (`nodejs24.x`, `jira:issuePanel`, `rovo:agent`, `rovo:mcp`, 3 `action` modules, zero external egress).
- `src/domain/kitEngine.js` — Pure JD parser, workplace setting detector, competency & 1–4 rubric builder, and Do-Not-Ask guardrails.
- `src/domain/feedbackEngine.js` — Pure evidence vs. vague-impression analyzer, bias-risk / missing-score / calibration-split detector, and human-approval-only memo formatter.
- `src/services/atlassianService.js` — `@forge/api` (Jira REST API v3 + Confluence REST API v2) and `@forge/kvs` persistence layer.
- `src/index.js` — Forge handlers for `panelHandler` (`@forge/resolver`) and shared Rovo/MCP actions.
- `src/frontend/index.jsx` — Native UI Kit (`@forge/react` v12) Jira Issue Panel.
- `scripts/seed-demo.mjs` — Idempotent fictional demo data seeder (1 Confluence JD page + 2 Jira candidate issues with 3 interviewer comments each; supports `--dry-run` and REST API mode).
- `test/engines.test.mjs` & `test/resolvers.test.mjs` — Automated Node unit tests with mocked Forge APIs.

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

### 3. Seed Fictional Demo Data
```bash
ATLASSIAN_SITE=https://<your-site>.atlassian.net \
ATLASSIAN_EMAIL=you@example.com \
ATLASSIAN_API_TOKEN=<your-api-token> \
node scripts/seed-demo.mjs --project <JIRA_PROJECT_KEY>
```

---

## Known Limits

- Core kit generation and feedback analysis run deterministically inside Forge Node.js (zero external LLM APIs or paid services). This guarantees zero external egress and Runs on Atlassian eligibility, while mapping job descriptions onto 6 curated competency archetypes rather than arbitrary free-form LLM generation when Rovo Chat is not invoked.
- Interactive Rovo Chat requires Rovo to be enabled on the target Atlassian Cloud site; on sites without Rovo, all kit, evidence, and human-approval workflows remain fully functional inside the Jira Issue Panel.
- `rovo:mcp` passed Forge manifest validation, `forge lint`, deployment, and Jira/Confluence installation; live invocation from an external third-party MCP client has not yet been tested end-to-end.

---

## AI & Tooling Disclosure

This project was planned, coded, tested, deployed, verified in the browser, and documented largely by AI agents (an Anthropic Claude coordinator and Google Gemini worker agents) running on the entrant's own computer under the entrant's accounts and standing instructions. The entrant decided to enter Codegeist 2026 and approved the Atlassian Forge developer terms within the free tier; the agents prepare the submission for the entrant's Devpost account. At runtime inside Atlassian Cloud, `Interview Kit Builder` uses Atlassian Rovo's built-in LLM orchestration to invoke our deterministic Node.js 24 Forge actions; no external AI APIs are called. All demo clinics, candidates, and interviewers are 100% fictional.

## License

MIT — see [LICENSE](./LICENSE).
