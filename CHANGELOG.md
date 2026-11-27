# Changelog

All notable changes to **Interview Loop Kit** are documented here.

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
