#!/usr/bin/env node
/**
 * Demo Data Seeding & Live Verification Script for Interview Loop Kit (Codegeist 2026)
 *
 * Seeds 100% fictional data:
 *   - 1 Confluence Job Description page ("Clinic Operations & Family Care Coordinator")
 *   - 2 Jira Candidate Issues with 3 interviewer feedback comments each
 *
 * Supported modes:
 *   1. Forge Webtrigger mode (recommended for dev site without exposing user API tokens):
 *        node scripts/seed-demo.mjs --webtrigger <URL> [--project <KEY>] [--verify] [--post-draft]
 *
 *   2. Direct Atlassian REST API mode (for external judges/developers):
 *        ATLASSIAN_SITE=https://your-site.atlassian.net \
 *        ATLASSIAN_EMAIL=you@example.com \
 *        ATLASSIAN_API_TOKEN=your-token \
 *        node scripts/seed-demo.mjs [--project <KEY>]
 */

const args = process.argv.slice(2);

function getArg(name) {
  const idx = args.indexOf(name);
  if (idx === -1) return null;
  return args[idx + 1] || null;
}

const hasFlag = (name) => args.includes(name);

const webtriggerUrl = getArg('--webtrigger') || process.env.FORGE_DEMO_WEBTRIGGER_URL || '';
const projectKeyArg = getArg('--project') || process.env.JIRA_PROJECT_KEY || '';
const shouldVerify = hasFlag('--verify');
const shouldPostDraft = hasFlag('--post-draft');

async function postJson(url, payload, headers = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...headers
    },
    body: JSON.stringify(payload)
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} from ${url}: ${JSON.stringify(json)}`);
  }
  return json;
}

async function runWebtriggerMode() {
  console.log('Checking site Jira projects & Confluence spaces via Forge dev trigger...');
  const status = await postJson(webtriggerUrl, { op: 'status' });
  console.log(`Found ${status.projects?.length || 0} Jira project(s) and ${status.spaces?.length || 0} Confluence space(s).`);

  console.log('Seeding fictional Confluence JD + 2 Jira candidate issues (3 comments each)...');
  const seeded = await postJson(webtriggerUrl, {
    op: 'seed',
    ...(projectKeyArg ? { projectKey: projectKeyArg } : {})
  });
  console.log(JSON.stringify(seeded, null, 2));

  if (shouldVerify && seeded.jira?.candidates?.length) {
    const issueKeys = seeded.jira.candidates.map((c) => c.key);
    console.log(`\nRunning live Forge actions (build-interview-kit, analyze-candidate-feedback, get-interview-kit) on ${issueKeys.join(', ')}...`);
    const verified = await postJson(webtriggerUrl, {
      op: 'verify-actions',
      issueKeys,
      confluencePageId: seeded.confluence?.pageId || '',
      postDraftComment: shouldPostDraft
    });
    console.log(JSON.stringify(verified, null, 2));
  }
}

async function runRestApiMode() {
  const site = (process.env.ATLASSIAN_SITE || '').replace(/\/+$/, '');
  const email = process.env.ATLASSIAN_EMAIL || '';
  const token = process.env.ATLASSIAN_API_TOKEN || '';

  if (!site || !email || !token) {
    console.error(
      'Usage:\n' +
      '  Mode 1 (Forge Webtrigger): node scripts/seed-demo.mjs --webtrigger <URL> [--project <KEY>] [--verify] [--post-draft]\n' +
      '  Mode 2 (REST API):         set ATLASSIAN_SITE, ATLASSIAN_EMAIL, ATLASSIAN_API_TOKEN and run node scripts/seed-demo.mjs'
    );
    process.exit(1);
  }

  const authHeader = `Basic ${Buffer.from(`${email}:${token}`).toString('base64')}`;
  const headers = { Authorization: authHeader, Accept: 'application/json', 'Content-Type': 'application/json' };

  // 1. Find Confluence space
  const spacesRes = await fetch(`${site}/wiki/api/v2/spaces?limit=25`, { headers });
  if (!spacesRes.ok) throw new Error(`Confluence spaces lookup failed (${spacesRes.status})`);
  const spacesData = await spacesRes.json();
  const targetSpace = (spacesData.results || []).find((s) => s.type === 'global') || (spacesData.results || [])[0];
  if (!targetSpace) throw new Error('No Confluence space found.');

  // 2. Create or reuse Confluence JD page
  const jdTitle = 'Job Description: Clinic Operations & Family Care Coordinator (Oakridge Pediatric Clinic)';
  const pagesRes = await fetch(`${site}/wiki/api/v2/pages?limit=50`, { headers });
  const pagesData = await pagesRes.json();
  let jdPage = (pagesData.results || []).find((p) => p.title === jdTitle);
  if (!jdPage) {
    const createPageRes = await fetch(`${site}/wiki/api/v2/pages`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        spaceId: String(targetSpace.id),
        status: 'current',
        title: jdTitle,
        body: {
          representation: 'storage',
          value:
            '<h2>Role Overview</h2><p>Oakridge Pediatric Clinic &amp; Early Care Hub (fictional) is hiring a Clinic Operations &amp; Family Care Coordinator to lead front-desk check-in, parent communication, EHR scheduling accuracy, and strict hygiene/HIPAA safety protocols.</p>'
        }
      })
    });
    if (!createPageRes.ok) throw new Error(`Create Confluence page failed (${createPageRes.status})`);
    jdPage = await createPageRes.json();
  }

  // 3. Find Jira project
  const projRes = await fetch(`${site}/rest/api/3/project/search?maxResults=50`, { headers });
  const projData = await projRes.json();
  const targetProject = (projectKeyArg && (projData.values || []).find((p) => p.key === projectKeyArg)) || (projData.values || [])[0];
  if (!targetProject) throw new Error('No Jira project found. Create a Jira project first.');

  console.log(`Seed target ready: Confluence page "${jdPage.title}" (ID ${jdPage.id}), Jira project ${targetProject.key}.`);
  console.log('For full idempotent candidate + feedback seeding + live action verification, use --webtrigger <URL> --verify.');
}

(async () => {
  try {
    if (webtriggerUrl) {
      await runWebtriggerMode();
    } else {
      await runRestApiMode();
    }
  } catch (err) {
    console.error('Seed failed:', err.message);
    process.exit(1);
  }
})();
