import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, lstat, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { basename, isAbsolute, join, sep } from 'node:path';
import test from 'node:test';
import { isDeepStrictEqual, promisify } from 'node:util';
import { runWorkflow } from './workflow.mjs';

async function dev(state, action, ...args) {
  try {
    const { stdout } = await promisify(execFile)('rstack', ['--format', 'json', 'dev', action, ...args], {
      env: { ...process.env, RSTACK_DEV_STATE_DIR: state, REGISTRY_STACK_POSTURE: 'development' },
      timeout: 60000,
    });
    return JSON.parse(stdout);
  } catch {
    // Child process errors can include request headers or the entire run report.
    throw new Error('Failed rstack dev ' + action + '. Check the local Evidence installation and example.');
  }
}

async function prepare(example, project) {
  await cp(example, project, {
    recursive: true,
    async filter(path) {
      if (basename(path).startsWith('.')) return false;
      if ((await lstat(path)).isSymbolicLink()) throw new Error('Use a clean standalone example');
      return true;
    },
  });
  const file = join(project, 'dev.yaml');
  const yaml = await readFile(file, 'utf8');
  const original = /^journeyFile: dev-journeys\.yaml$/m;
  assert.ok(original.test(yaml), 'Expected the standalone Evidence example');
  // Use only the built-in definitions journey. No synthetic source or assertion is needed.
  await writeFile(file, yaml.replace(original, 'journeyFile: dev-discovery-journeys.yaml'));
}

async function checkProvider(state, run) {
  const baseUrl = run.products.evidence;
  assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(baseUrl), 'Expected run-local Evidence');
  const report = await dev(state, 'token', run.run_id, '--as', 'caller');
  const credential = report.credentials.find(item => item.product === 'evidence');
  const path = await realpath(credential.header_file);
  assert.ok(path.startsWith(await realpath(state) + sep), 'Expected a run-local header file');
  const token = /^Authorization: Bearer (\S+)\n$/.exec(await readFile(path, 'utf8'))?.[1];
  assert.ok(token, 'Expected a short-lived caller token');

  let document;
  try {
    const response = await fetch(baseUrl + '/v1/evidence-definitions', {
      headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' },
      redirect: 'error', signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error('Definitions unavailable');
    document = await response.json();
  } catch {
    throw new Error('Could not read the standalone Evidence definitions');
  }
  const { audience, issuedBy, providedBy, definitions } = document;
  const adult = definitions.filter(item => item.handle === 'adult-status');
  assert.equal(adult.length, 1);
  const { handle, requirement, purpose, evidenceType, configurationRevision } = adult[0];
  assert.ok(audience === 'urn:example:audience:standalone-app' &&
    requirement === 'urn:example:requirement:adult-status:v1' && purpose === 'age-check');
  const definition = { audience, issuedBy, providedBy, handle, requirement, purpose, evidenceType, configurationRevision };
  const config = { mode: 'evidence-definition', baseUrl, development: true, token, definition };
  async function check() {
    try {
      return await runWorkflow(config, 'checkAccess');
    } catch {
      throw new Error('OpenFn failed to check the standalone Evidence definition');
    }
  }
  const matched = await check();
  assert.ok(isDeepStrictEqual(matched, { status: 'visible', reason: 'matched' }), 'Expected the selected definition');
  definition.configurationRevision = configurationRevision.replace(/^sha256:([a-f0-9])/, (_, digit) =>
    digit === '0' ? 'sha256:1' : 'sha256:0');
  const changed = await check();
  assert.ok(isDeepStrictEqual(changed, { status: 'unknown', reason: 'mismatch' }), 'Expected revision mismatch');
}

test('OpenFn checks a live standalone Evidence definition without requesting an assertion', async () => {
  const { EVIDENCE_EXAMPLE_DIR, DISCOVERY_SCRATCH } = process.env;
  assert.ok(isAbsolute(EVIDENCE_EXAMPLE_DIR ?? '') && isAbsolute(DISCOVERY_SCRATCH ?? ''),
    'Set EVIDENCE_EXAMPLE_DIR and DISCOVERY_SCRATCH to absolute paths');
  const scratch = await mkdtemp(join(DISCOVERY_SCRATCH, 'evidence-definitions-'));
  const project = join(scratch, 'standalone');
  const state = join(scratch, 'state');
  let run;
  try {
    await prepare(EVIDENCE_EXAMPLE_DIR, project);
    run = await dev(state, 'start', project, '--ttl', '10m');
    await checkProvider(state, run);
  } finally {
    if (run) await dev(state, 'stop', run.run_id);
    await rm(scratch, { recursive: true });
  }
});
