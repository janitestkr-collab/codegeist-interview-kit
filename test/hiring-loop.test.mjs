import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import crypto from 'node:crypto';
import { parse } from 'yaml';
import { parse as parseJS } from '@babel/parser';
import * as seed from '../src/domain/demoSeedData.js';
import { screenInterviewQuestion } from '../src/domain/biasGuard.js';
import { buildSandbox, sandboxSource } from '../scripts/build-sandbox.mjs';
import { analyzeCandidateFeedbackAction, buildInterviewKitAction } from '../src/index.js';
import { setAtlassianClientsForTest, resetAtlassianClients, textToAdf } from '../src/services/atlassianService.js';
import { createMockAtlassianEnvironment } from './support/mockAtlassian.mjs';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

test('Practice catches all six kit questions and accepts their role-specific alternatives', () => {
  const { guardrails } = buildSandbox();
  assert.equal(guardrails.length, 6);
  for (const rule of guardrails) {
    assert.equal(screenInterviewQuestion(rule.avoid, guardrails), rule);
    assert.equal(screenInterviewQuestion(rule.askInstead, guardrails), null);
  }
  assert.match(screenInterviewQuestion('Are you pregnant?', guardrails).askInstead, /7:30am/);
  assert.match(screenInterviewQuestion('Are you planning to start a family?', guardrails).askInstead, /7:30am/);
  assert.match(screenInterviewQuestion('Do you have any kids?', guardrails).askInstead, /7:30am/);
  assert.equal(screenInterviewQuestion('Have you worked with children in a childcare centre?', guardrails), null);
  assert.equal(screenInterviewQuestion('Can you explain a difficult handoff?', guardrails), null);
});

test('Offline sandbox matches all sixteen engine drafts, gates, split boundaries and redactions', () => {
  const html = read('docs/index.html').replaceAll('\r\n', '\n');
  assert.ok(html.includes(sandboxSource().replaceAll('\r\n', '\n')), 'Run node scripts/build-sandbox.mjs to sync the showcase');
  const { candidates } = buildSandbox();
  assert.deepEqual(candidates.map(c => c.name), ['Priya Nair', 'Jordan Alvarez', 'Sam Rivera']);
  assert.deepEqual(candidates.map(c => c.versions.length), [4, 4, 8]);
  const versions = new Set();
  for (const [i, person] of candidates.entries()) {
    assert.equal(person.initial, i === 1 ? 2 : 0);
    for (const [key, memo] of person.versions.entries()) {
      assert.equal(memo.missing, key & 1 ? 0 : 1);
      assert.equal(memo.flags, i === 2 && !(key & 4) ? 1 : 0);
      assert.equal(memo.gaps, key & 2 ? 1 : 0);
      assert.equal(Math.max(...memo.scores) - Math.min(...memo.scores) >= 2, Boolean(memo.gaps));
      assert.equal(memo.ready, !memo.missing && !memo.flags && !memo.gaps);
      assert.ok(memo.advisory > 0);
      assert.match(memo.draft, /HUMAN APPROVAL REQUIRED/);
      assert.doesNotMatch(memo.draft, /Priya Nair|Jordan Alvarez|Sam Rivera|Hannah Sato|Elena Ortiz|Marcus Bennett|young kids|starting a family|Oakridge/);
      assert.ok(memo.draft.includes(memo.version));
      versions.add(memo.version);
    }
  }
  assert.equal(versions.size, 16);
});

test('Demo preview follows the actual space selection in the empty state and confirmation', () => {
  for (const id of [undefined, '', '   ', '__jira_only__']) {
    assert.equal(seed.demoSeedSummary(id), '3 Jira candidates');
  }
  assert.equal(seed.demoSeedSummary('123'), '3 Jira candidates + 1 Confluence JD');
  const hub = read('src/frontend/projectHub.jsx');
  assert.match(hub, /demoSeedSummary\(selectedSpaceOption\?\.value\)/);
  assert.match(hub, /description=\{[^}]*\$\{seedSummary\}/);
  assert.match(hub, /<ModalBody>[\s\S]*?\{seedSummary\}/);
  assert.doesNotMatch(hub, /creates 1 (fictional )?Confluence|1 JD \+ 3 Candidates/i);
});

test('Guardrail table reserves a fixed percentage for complete protected-area words', () => {
  const source = read('src/frontend/index.jsx');
  const start = source.indexOf('<DynamicTable', source.indexOf('Do Not Ask — Protected Characteristics'));
  const jsx = source.slice(start, source.indexOf('/>', start) + 2);
  const table = parseJS(jsx, { plugins: ['jsx'] }).program.body[0].expression;
  const attrs = table.openingElement.attributes;
  assert.ok(attrs.some(attr => attr.name.name === 'isFixedSize' && attr.value === null));
  const head = attrs.find(attr => attr.name.name === 'head').value.expression;
  const cells = head.properties.find(prop => prop.key.name === 'cells').value.elements;
  const first = Object.fromEntries(cells[0].properties.map(prop => [prop.key.name, prop.value.value]));
  assert.equal(first.key, 'cat');
  assert.ok(first.width >= 24 && first.width <= 30);
});

test('Rovo Analyze publishes only with the declared boolean and reviewed string on fresh evidence', async () => {
  const action = parse(read('manifest.yml')).modules.action.find(item => item.key === 'analyze-candidate-feedback');
  assert.deepEqual(Object.keys(action.inputs).sort(), ['issueKey', 'postDraftComment', 'reviewedMemoFingerprint']);
  assert.equal(action.inputs.reviewedMemoFingerprint.type, 'string');
  assert.equal(action.inputs.reviewedMemoFingerprint.required, false);
  assert.equal(action.inputs.postDraftComment.type, 'boolean');
  assert.match(action.inputs.postDraftComment.description, /reviewedMemoFingerprint/);
  const env = createMockAtlassianEnvironment();
  const ctx = { accountId: 'acct-mgr-1' };
  const issueKey = 'HIRE-1';
  const analyze = inputs => analyzeCandidateFeedbackAction({ inputs: { issueKey, ...inputs } }, ctx);
  setAtlassianClientsForTest({ apiClient: env.mockApi, kvsClient: env.mockKvs });
  try {
    await buildInterviewKitAction({ issueKey, confluencePageId: '55501' }, ctx);
    const comments = env.jiraComments.get(issueKey);
    comments.push({
      id: '30004', author: { displayName: 'Reviewer', accountId: 'acct-reviewer' },
      body: textToAdf('Scheduling, Documentation & Detail Accuracy (3/4): Verified 40 insurance forms before check-in.')
    });
    const review = await analyze({});
    assert.equal(review.evidenceReadiness, 'READY_FOR_HUMAN_DECISION');
    const fp = review.evidenceFingerprint;
    const count = comments.length;
    for (const inputs of [
      { reviewedMemoFingerprint: fp },
      { postDraftComment: 'false', reviewedMemoFingerprint: fp },
      { postDraftComment: 'true', reviewedMemoFingerprint: fp },
      { postDraftComment: true, expectedMemoFingerprint: fp },
      { postDraftComment: true, reviewedMemoFingerprint: [fp] },
      { postDraftComment: true }
    ]) {
      const result = await analyze(inputs);
      assert.equal(result.postedCommentId, null);
      assert.ok(result.draftMemoText.length > 0);
      if (inputs.postDraftComment === true) assert.equal(result.draftCommentBlocked, true);
    }
    assert.equal(comments.length, count);
    const sent = await analyze({ postDraftComment: true, reviewedMemoFingerprint: fp });
    assert.ok(sent.postedCommentId);
    assert.equal(comments.length, count + 1);
    assert.equal(sent.autoDecisionBlocked, true);
  } finally {
    resetAtlassianClients();
  }
});

test('Revert proof bundle emits zero PII, keeps unified errata, and preserves frozen 3.1.0 URL and 14 PNG pins', () => {
  const { revert } = buildSandbox();
  const serialized = JSON.stringify(revert);
  // Zero PII or full 64-char SHA-256 hashes in browser bundle
  assert.doesNotMatch(serialized, /Priya|Jordan|Sam|Hannah|Elena|Marcus|Bennett|Sato|Ortiz|Oakridge|medication|acct-/i);
  assert.doesNotMatch(serialized, /[0-9a-f]{64}/i);
  assert.equal(revert.fingerprints.a.length, 16);
  assert.equal(revert.fingerprints.b.length, 16);
  assert.notEqual(revert.fingerprints.a, revert.fingerprints.b);
  assert.equal(revert.fingerprints.revertedMatchesA, true);

  const html = read('docs/index.html');
  const readme = read('README.md');
  const errata = 'Jira-only creates three issues. A JD needs a selected space. The demo reports 83 tests. The audited 3.2 source passed 88. A blocked post returns a null comment ID. Draft text can still be present.';
  for (const [name, content] of [['docs/index.html', html], ['README.md', readme]]) {
    assert.ok(content.includes(errata), `${name} must contain the exact unified errata`);
    assert.ok(content.includes('00:26') && content.includes('02:34') && content.includes('02:40'), `${name} must include errata timestamps`);
    assert.doesNotMatch(content, /[CDF]:\\|₩|winning-bar\.md|audit-g3-/i, `${name} must have zero internal paths or tokens`);
  }
  assert.ok(html.includes('id="revert"'));
  assert.ok(html.includes('Delete the new comment'));
  assert.ok(html.includes('Follow-up Interview'));
  assert.ok(html.includes('Simulated offline replay'));
  assert.ok(html.includes('Zero auto-decision, zero writes'));

  // Frozen Production 3.1.0 Forge install URL (3/3 byte-identical, 1,459 B)
  const urlRe = /https:\/\/developer\.atlassian\.com\/console\/install\/[^\s)"']+/g;
  const readmeUrls = readme.match(urlRe) || [];
  const htmlUrls = (html.match(urlRe) || []).map((u) => u.replaceAll('&amp;', '&'));
  assert.equal(readmeUrls.length, 1);
  assert.equal(htmlUrls.length, 2);
  for (const u of [...readmeUrls, ...htmlUrls]) {
    assert.equal(Buffer.byteLength(u), 1459);
    assert.equal(
      crypto.createHash('sha256').update(u).digest('hex'),
      '823ce1bc8e99a7e4c3ec4226c769e3e8595d33f23c795820f06b38970a40343d'
    );
  }

  // Frozen 14 Production 3.1.0 PNG captures unchanged
  const pngDir = new URL('../docs/screens/', import.meta.url);
  const pngs = readdirSync(pngDir).filter((f) => f.endsWith('.png')).sort();
  assert.equal(pngs.length, 14);
  const h = crypto.createHash('sha256');
  for (const f of pngs) h.update(readFileSync(new URL(f, pngDir)));
  assert.equal(h.digest('hex'), '74a9907cbfbf398c5344c4d3cd504eb1d669c361dd11e6f0b569b91bc92d4aa1');
});
