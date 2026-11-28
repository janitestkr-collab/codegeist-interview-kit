#!/usr/bin/env node
/**
 * Demo Data Seeding & Live Verification Script for Interview Loop Kit (Codegeist 2026)
 *
 * Seeds 100% fictional data (zero real personal data):
 *   - 1 Confluence Job Description page ("Clinic Operations & Family Care Coordinator")
 *   - 1 Jira project (uses --project <KEY> or first available project on the site)
 *   - 2 Jira Candidate Issues (fictional candidates Priya Nair & Jordan Alvarez)
 *   - 3 Interviewer feedback comments per candidate (illustrating concrete evidence,
 *     vague judgements like "seemed nice"/"good energy", missing scores, and a 2-point calibration split)
 *
 * Modes:
 *   1. Offline Dry Run (validates fictional dataset without contacting Atlassian):
 *        node scripts/seed-demo.mjs --dry-run
 *
 *   2. Forge Webtrigger mode (dev-only trigger; no user API token needed on disk):
 *        node scripts/seed-demo.mjs --webtrigger <URL> [--project <KEY>] [--verify] [--post-draft]
 *
 *   3. Direct Atlassian REST API mode (for external judges/developers):
 *        ATLASSIAN_SITE=https://your-site.atlassian.net \
 *        ATLASSIAN_EMAIL=you@example.com \
 *        ATLASSIAN_API_TOKEN=your-token \
 *        node scripts/seed-demo.mjs [--project <KEY>]
 */

import { DEMO_DATASET } from '../src/domain/demoSeedData.js';
export { DEMO_DATASET };

function textToAdf(text) {
  const content = String(text || '')
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0)
    .map((line) => ({ type: 'paragraph', content: [{ type: 'text', text: line }] }));
  return { type: 'doc', version: 1, content };
}

async function postJson(url, payload, headers = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...headers },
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

async function runWebtriggerMode({ webtriggerUrl, projectKeyArg, shouldVerify, shouldPostDraft }) {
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
    console.log(`\nRunning live Forge actions on ${issueKeys.join(', ')}...`);
    const verified = await postJson(webtriggerUrl, {
      op: 'verify-actions',
      issueKeys,
      confluencePageId: seeded.confluence?.pageId || '',
      postDraftComment: shouldPostDraft
    });
    console.log(JSON.stringify(verified, null, 2));
  }
}

async function runRestApiMode({ projectKeyArg }) {
  const site = (process.env.ATLASSIAN_SITE || '').replace(/\/+$/, '');
  const email = process.env.ATLASSIAN_EMAIL || '';
  const token = process.env.ATLASSIAN_API_TOKEN || '';

  if (!site || !email || !token) {
    console.error(
      'Usage:\n' +
      '  Dry run (offline):         node scripts/seed-demo.mjs --dry-run\n' +
      '  Mode 1 (Forge Webtrigger): node scripts/seed-demo.mjs --webtrigger <URL> [--project <KEY>] [--verify] [--post-draft]\n' +
      '  Mode 2 (REST API):         set ATLASSIAN_SITE, ATLASSIAN_EMAIL, ATLASSIAN_API_TOKEN and run node scripts/seed-demo.mjs [--project <KEY>]'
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
  const pagesRes = await fetch(`${site}/wiki/api/v2/pages?limit=50`, { headers });
  const pagesData = await pagesRes.json();
  let jdPage = (pagesData.results || []).find((p) => p.title === DEMO_DATASET.confluencePage.title);
  let jdCreated = false;
  if (!jdPage) {
    const createPageRes = await fetch(`${site}/wiki/api/v2/pages`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        spaceId: String(targetSpace.id),
        status: 'current',
        title: DEMO_DATASET.confluencePage.title,
        body: { representation: 'storage', value: DEMO_DATASET.confluencePage.htmlBody }
      })
    });
    if (!createPageRes.ok) throw new Error(`Create Confluence page failed (${createPageRes.status})`);
    jdPage = await createPageRes.json();
    jdCreated = true;
  }

  // 3. Find target Jira project & issue type
  const projRes = await fetch(`${site}/rest/api/3/project/search?maxResults=50`, { headers });
  const projData = await projRes.json();
  const targetProject = (projectKeyArg && (projData.values || []).find((p) => p.key === projectKeyArg)) || (projData.values || [])[0];
  if (!targetProject) throw new Error('No Jira project found. Create a Jira project first.');

  const projDetailRes = await fetch(`${site}/rest/api/3/project/${targetProject.key}`, { headers });
  const projDetail = await projDetailRes.json();
  const issueTypes = projDetail.issueTypes || [];
  const taskType = issueTypes.find((t) => !t.subtask && /task|story|candidate/i.test(t.name)) || issueTypes.find((t) => !t.subtask) || issueTypes[0];

  // 4. Create 2 fictional candidate issues + 3 interviewer comments each (idempotent)
  const searchRes = await fetch(`${site}/rest/api/3/search/jql`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      jql: `project = "${targetProject.key}" AND labels = "interview-loop-demo"`,
      maxResults: 25,
      fields: ['summary']
    })
  });
  const searchData = searchRes.ok ? await searchRes.json() : { issues: [] };
  const existingIssues = searchData.issues || [];

  const seededCandidates = [];
  for (const cand of DEMO_DATASET.candidates) {
    let issueRecord = existingIssues.find((i) => i.fields?.summary === cand.summary);
    let created = false;
    if (!issueRecord) {
      const createRes = await fetch(`${site}/rest/api/3/issue`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          fields: {
            project: { key: targetProject.key },
            issuetype: { id: taskType.id },
            summary: cand.summary,
            description: textToAdf(cand.descriptionTemplate(jdPage.id)),
            labels: cand.labels
          }
        })
      });
      if (!createRes.ok) throw new Error(`Create Jira issue failed (${createRes.status}): ${await createRes.text()}`);
      issueRecord = await createRes.json();
      created = true;
      for (const commentText of cand.comments) {
        const cRes = await fetch(`${site}/rest/api/3/issue/${issueRecord.key}/comment`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ body: textToAdf(commentText) })
        });
        if (!cRes.ok) throw new Error(`Add comment to ${issueRecord.key} failed (${cRes.status})`);
      }
    }
    seededCandidates.push({
      key: issueRecord.key,
      summary: cand.summary,
      created,
      commentCount: cand.comments.length
    });
  }

  console.log(JSON.stringify({
    ok: true,
    confluence: { spaceKey: targetSpace.key, pageId: String(jdPage.id), title: jdPage.title, created: jdCreated },
    jira: { projectKey: targetProject.key, candidates: seededCandidates }
  }, null, 2));
}

function isDirectCliRun() {
  return process.argv[1] && process.argv[1].endsWith('seed-demo.mjs');
}

if (isDirectCliRun()) {
  const args = process.argv.slice(2);
  const getArg = (name) => {
    const idx = args.indexOf(name);
    return idx === -1 ? null : (args[idx + 1] || null);
  };
  const hasFlag = (name) => args.includes(name);

  if (hasFlag('--dry-run')) {
    console.log(JSON.stringify({
      ok: true,
      mode: 'dry-run',
      confluencePageTitle: DEMO_DATASET.confluencePage.title,
      candidateCount: DEMO_DATASET.candidates.length,
      candidates: DEMO_DATASET.candidates.map((c) => ({
        summary: c.summary,
        commentCount: c.comments.length,
        labels: c.labels
      }))
    }, null, 2));
    process.exit(0);
  }

  const webtriggerUrl = getArg('--webtrigger') || process.env.FORGE_DEMO_WEBTRIGGER_URL || '';
  const projectKeyArg = getArg('--project') || process.env.JIRA_PROJECT_KEY || '';
  const shouldVerify = hasFlag('--verify');
  const shouldPostDraft = hasFlag('--post-draft');

  (async () => {
    try {
      if (webtriggerUrl) {
        await runWebtriggerMode({ webtriggerUrl, projectKeyArg, shouldVerify, shouldPostDraft });
      } else {
        await runRestApiMode({ projectKeyArg });
      }
    } catch (err) {
      console.error('Seed failed:', err.message);
      process.exit(1);
    }
  })();
}
