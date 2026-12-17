/**
 * The checks, checked. Each case breaks something on purpose — injected CSS,
 * an injected server fault, a simulated network failure, a dead server;
 * never a code change — and asserts three things about the run:
 *
 *   exit     the exit code (1 = a product verdict: FAIL or known DEFECT,
 *            2 = the run could not verify: ERROR / environment);
 *   expect   the finding that must be printed;
 *   forbid   what must not be printed (e.g. "DEFECT" when the failure is
 *            unrelated to the known defect).
 *
 * A case that does not come out exactly so means the harness cannot tell
 * that kind of failure apart, and the self-test fails.
 *
 *   CHROME_PATH=… node selftest.mjs [filter]
 */
import { spawn, spawnSync } from 'node:child_process';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const filter = process.argv[2] ?? '';

const KNOWN_DEFECT_CHECK = 'edited after Run checks';

/*
 * A stand-in for a dev server that lost its nested routes (Next's dev server
 * sometimes answers 404 for every /api/projects/<id>/commands/* route): the
 * project list and creation work, everything nested answers a 404 page.
 */
const ROUTES_404_PORT = 3999;
const routes404 = spawn(
  process.execPath,
  [
    '-e',
    `require('node:http').createServer((request, response) => {
      const json = (status, body) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(body)); };
      if (request.url === '/api/projects' && request.method === 'GET') return json(200, { entries: [] });
      if (request.url === '/api/projects' && request.method === 'POST') return json(201, { project: { projectId: 'project-stub' } });
      if (request.method === 'DELETE') return json(200, { success: true });
      response.writeHead(404, { 'content-type': 'text/html' });
      response.end('<!DOCTYPE html><title>404: This page could not be found.</title>');
    }).listen(${ROUTES_404_PORT}, '127.0.0.1');`,
  ],
  { stdio: 'ignore' },
);
await new Promise((resolve) => setTimeout(resolve, 500));

const CASES = [
  /* ---------------------------------------------- visual regressions: FAIL */
  {
    name: 'a missing control in the inspector',
    script: 'compare.mjs',
    args: ['^61'],
    env: { INJECT_CSS: '.design-inspector .inspector-footer{display:none}' },
    exit: 1,
    expect: /control missing: button "Delete item"/u,
  },
  {
    name: 'a part drawn without its footer',
    script: 'compare.mjs',
    args: ['^52'],
    env: { INJECT_CSS: '.system-node-foot{display:none}' },
    exit: 1,
    expect: /component differs: "Route log API"/u,
  },
  {
    name: 'hidden journey marks and a recoloured label',
    script: 'compare.mjs',
    args: ['^30'],
    env: { INJECT_CSS: '.project-card-journey{visibility:hidden} .projects-sort{color:#fff}' },
    exit: 1,
    expect: /text missing: "II"[\s\S]*text set differently: "Most recently changed first"/u,
  },
  {
    name: 'a dropped focus ring',
    script: 'compare.mjs',
    args: ['^32'],
    env: { INJECT_CSS: '#projects-rename-input{box-shadow:none!important;border-color:rgba(236,228,216,.13)!important}' },
    exit: 1,
    expect: /structure missing: region/u,
  },
  {
    name: 'the narrow context line cutting its last item (390px)',
    script: 'compare.mjs',
    args: ['^92'],
    // The whole fix reverted: no wrap, items that never shrink, no ellipsis.
    env: {
      VIEWPORT: '390x844',
      INJECT_CSS:
        ".pal-context-line{flex-wrap:nowrap!important} .pal-context-item{flex:none!important;max-width:none!important} .product-pal-dialog-popup[data-variant='sheet'] .pal-context-item:nth-child(n+3){flex-basis:auto!important} .pal-context-label{overflow:visible!important}",
    },
    exit: 1,
    expect: /text clipped without an ellipsis: "working revision \d+"/u,
  },
  {
    name: 'a control missing from the account dialog (no longer under a data region)',
    script: 'compare.mjs',
    args: ['^22'],
    env: { INJECT_CSS: '.auth-security-row .button{display:none!important}' },
    exit: 1,
    expect: /control missing: button "Add a passkey"/u,
  },
  {
    name: 'two texts drawn over each other in the same layer',
    script: 'compare.mjs',
    args: ['^30'],
    env: { INJECT_CSS: '.projects-subtitle{margin-top:-30px!important}' },
    exit: 1,
    expect: /texts collide: "Your projects" × "Each one an idea/u,
  },
  {
    name: 'the phone stage bar status running under its buttons (390px)',
    script: 'compare.mjs',
    args: ['^61'],
    env: { VIEWPORT: '390x844', INJECT_CSS: '.stage-line{flex-wrap:nowrap!important;height:auto!important;overflow:visible!important}' },
    exit: 1,
    expect: /texts collide: "working r\d+" × "Save design"/u,
  },
  {
    name: 'the saved-export card wider than a phone (390px)',
    script: 'compare.mjs',
    args: ['^82'],
    env: { VIEWPORT: '390x844', INJECT_CSS: '.export-commands{width:460px!important}' },
    exit: 1,
    // The phone well scrolls, so the too-wide card shows as its commands
    // running past the card's edge.
    expect: /content spills out of its box: div\.panel-plane — code "\$ cd VibeProductPal-V1-Export/u,
  },
  {
    name: 'the saved-export actions spilling out of their card (390px)',
    script: 'compare.mjs',
    args: ['^82'],
    env: { VIEWPORT: '390x844', INJECT_CSS: ".vpp-web-shell[data-layout='narrow'] .export-saved{align-self:stretch!important;min-height:0!important;padding-top:70px!important}" },
    exit: 1,
    expect: /content spills out of its box: div\.panel-plane — button "Back to projects"/u,
  },
  {
    name: 'the review spread stretched to its surface, its last line over the edge (1024×768)',
    script: 'compare.mjs',
    args: ['^43'],
    env: { VIEWPORT: '1024x768', INJECT_CSS: '.review-spread{align-self:stretch!important}' },
    exit: 1,
    expect: /content spills out of its box: div\.review-spread/u,
  },
  {
    name: 'the narrow ask bar floating over the plan',
    script: 'interactions.mjs',
    args: ['never covers'],
    env: { INJECT_CSS: ".vpp-web-shell[data-layout='narrow'] .arena-content{margin-bottom:0!important}" },
    exit: 1,
    expect: /hidden under the ask bar/u,
  },

  /* ----------------------- a scenario that cannot reach its state: ERROR */
  {
    name: 'a board whose save fails mid-scenario (injected 503) is not judged visually',
    script: 'compare.mjs',
    args: ['^44'],
    env: { FAULT: JSON.stringify({ match: 'POST .*/checkpoints .*"Brainstorm"', status: 503 }) },
    exit: 2,
    expect: /ERROR 44-plan-saved: the scenario could not reach the board’s state — ScenarioError: the "Plan saved" toast did not happen within 60s/u,
    forbid: /^(PASS|FAIL) {2}44/mu,
  },
  {
    name: 'a board whose seed cannot be written (network failure) is not judged visually',
    script: 'compare.mjs',
    args: ['^61'],
    env: { SIMULATE_FETCH_FAILURE: 'commands/design .*"action"' },
    exit: 2,
    expect: /ERROR 61-design-editor: unexpected error — EnvironmentError: POST \/api\/projects\/[^ ]+\/commands\/design could not reach [^:]+:\/\/[^:]+:\d+: ECONNRESET/u,
    forbid: /^(PASS|FAIL) {2}61/mu,
  },

  /* ---------------------------- the known defect and its look-alikes */
  {
    name: 'seeding fails with "fetch failed" before Run checks: ERROR, never DEFECT',
    script: 'interactions.mjs',
    args: [KNOWN_DEFECT_CHECK],
    // The Preview build is the last seed step before the check's operation.
    env: { SIMULATE_FETCH_FAILURE: 'commands/start .*"Product"' },
    exit: 2,
    expect: /ERROR {2}source · a file edited after Run checks still saves[\s\S]*ECONNRESET[\s\S]*reached: nothing/u,
    forbid: /DEFECT source/u,
  },
  {
    name: 'the checks themselves fail (injected 503): FAIL, never DEFECT',
    script: 'interactions.mjs',
    args: [KNOWN_DEFECT_CHECK],
    env: { FAULT: JSON.stringify({ match: 'POST .*/commands/prototype .*"task":"typecheck"', status: 503, times: 1 }) },
    exit: 1,
    expect: /FAIL {3}source · a file edited after Run checks still saves\n\s+Checks did not pass first/u,
    forbid: /DEFECT source/u,
  },
  {
    name: 'the save after checks fails some other way (injected 500): FAIL, never DEFECT',
    script: 'interactions.mjs',
    args: [KNOWN_DEFECT_CHECK],
    env: {
      FAULT: JSON.stringify({
        match: 'POST .*/commands/prototype .*"action":"patch"',
        status: 500,
        body: { success: false, error: { code: 'INTERNAL', message: 'Injected: the disk is full' } },
      }),
    },
    exit: 1,
    expect: /FAIL {3}source · a file edited after Run checks still saves\n\s+.*does not match the known defect.*Injected: the disk is full/u,
    forbid: /DEFECT source/u,
  },
  {
    name: 'the known defect itself: DEFECT with the server’s own words, and a red run',
    script: 'interactions.mjs',
    args: [KNOWN_DEFECT_CHECK],
    env: {},
    exit: 1,
    expect: /DEFECT source · a file edited after Run checks still saves\n\s+reached: seeded → code open → checks passed → save sent[\s\S]*evidence: .*(exceeds the bounded source-file limit|base hash is stale)/u,
    forbid: /^PASS /mu,
  },
  {
    name: 'a dev server whose nested routes answer 404: an environment error, not board failures',
    script: 'compare.mjs',
    args: ['^30'],
    env: { VPP_ORIGIN: `http://127.0.0.1:${ROUTES_404_PORT}` },
    exit: 2,
    expect: /ERROR {2}environment:[\s\S]*POST \.\.\.\/commands\/brainstorm answered 404 text\/html/u,
    forbid: /^(PASS|FAIL) /mu,
  },
  {
    name: 'a server that does not answer: nothing is verified',
    script: 'interactions.mjs',
    args: [KNOWN_DEFECT_CHECK],
    env: { VPP_ORIGIN: 'http://127.0.0.1:9' },
    exit: 2,
    expect: /ERROR {2}environment: the app at http:\/\/127\.0\.0\.1:9 is not usable for verification — nothing was checked/u,
    forbid: /DEFECT|PASS /u,
  },
];

let failures = 0;
let ran = 0;
for (const testCase of CASES) {
  if (filter && !new RegExp(filter, 'iu').test(testCase.name)) continue;
  ran += 1;
  const run = spawnSync(process.execPath, [testCase.script, ...testCase.args], {
    cwd: here,
    env: { ...process.env, ...testCase.env },
    encoding: 'utf8',
    timeout: 900_000,
  });
  const output = `${run.stdout}${run.stderr}`;
  const problems = [];
  if (run.status !== testCase.exit) problems.push(`exit ${run.status ?? run.signal}, expected ${testCase.exit}`);
  if (!testCase.expect.test(output)) problems.push(`expected finding not printed: ${testCase.expect}`);
  if (testCase.forbid?.test(output)) problems.push(`printed what it must not: ${testCase.forbid}`);
  if (problems.length === 0) console.log(`CAUGHT  ${testCase.name}  (exit ${run.status})`);
  else {
    failures += 1;
    console.log(`MISSED  ${testCase.name}\n        ${problems.join('\n        ')}\n        output: ${output.replace(/\s+/gu, ' ').slice(0, 900)}`);
  }
}
routes404.kill();
console.log(`\n${ran - failures} of ${ran} deliberate failures classified correctly`);
process.exitCode = failures === 0 && ran > 0 ? 0 : 1;
