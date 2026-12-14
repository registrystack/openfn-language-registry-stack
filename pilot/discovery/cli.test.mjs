import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { startLab } from './lab.mjs';

test('OpenFn CLI populates the metadata explorer from the configured directory without provider traffic',
  { skip: !process.env.OPENFN_CLI }, async t => {
    const scratch = await mkdtemp(join(process.env.DISCOVERY_SCRATCH || tmpdir(), 'openfn-'));
    t.after(() => rm(scratch, { recursive: true, force: true }));
    const fixtures = !process.env.DISCOVERY_CATALOG_LIVE;
    const lab = await startLab({ fixtures });
    t.after(lab.close);
    const adaptor = process.env.DISCOVERY_ADAPTOR_DIR ||
      fileURLToPath(new URL('../../packages/registry-discovery', import.meta.url));
    const state = join(scratch, 'state.json');
    async function generate(configuration) {
      await writeFile(state, JSON.stringify({ configuration }));
      const { stdout, stderr } = await promisify(execFile)(process.env.OPENFN_CLI, [
        'metadata', '-s', state, '-a', adaptor, '--repo-dir', scratch, '--force', '--log-json', '--log', 'debug',
      ], { timeout: 15000 });
      assert.ok(!(stdout + stderr).includes('synthetic-private-canary'), 'OpenFn must mask credential contents');
      const path = stdout.trim().split('\n').flatMap(line => JSON.parse(line).message ?? []).at(-1);
      assert.ok(path.startsWith(scratch + '/') && path.endsWith('.json'), 'Expected a metadata cache path');
      const tree = JSON.parse(await readFile(path));
      assert.ok(tree.created);
      assert.ok(!JSON.stringify(tree).includes('synthetic-private-canary'), 'Credential data cannot enter metadata');
      return tree.children;
    }
    const rows = await generate(lab.discovery);
    for (const title of ['OpenCRVS birth registration', 'DHIS2 Tracker', 'Health regions']) {
      assert.ok(rows.some(row => row.label.includes(title)));
    }
    const [route] = await generate(lab.xroad);
    assert.equal(route.name, 'regions');
    assert.equal(route.children[0].name, 'GET /v1/regions');
    for (const mode of ['consultation', 'evidence-definition']) {
      const tree = await generate({ mode, baseUrl: lab.discovery.baseUrl, token: 'synthetic-private-canary' });
      assert.deepEqual(tree, []);
    }
    if (!fixtures) {
      const [ministry] = await generate({ mode: 'participants', baseUrl: lab.discovery.baseUrl, development: true });
      assert.equal(ministry.name, 'example-manifest');
      assert.equal(ministry.children.length, 3);
      const [provider] = await generate(lab.evidence);
      assert.equal(provider.children[0].name, 'urn:example:evidence-type:adult-status');
    }
    assert.deepEqual(lab.calls, []);
  });
