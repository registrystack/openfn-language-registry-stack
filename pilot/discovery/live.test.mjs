import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { registryCommand, startDiscovery, startPublication } from './live.mjs';

test('a source build supplies all three tools and its macOS runtime path', () => {
  const env = { DISCOVERY_BIN_DIR: '/build', REGISTRY_CARGO_RUNTIME_LIBRARY_PATH: '/runtime' };
  for (const tool of ['registry-manifest', 'discoveryctl', 'discovery']) {
    const command = registryCommand(tool, ['--version'], env, 'darwin');
    assert.equal(command.file, '/build/' + tool);
    assert.deepEqual(command.args, ['--version']);
    assert.equal(command.env.DYLD_LIBRARY_PATH, '/runtime');
  }
  assert.equal(env.DYLD_LIBRARY_PATH, undefined);
  assert.deepEqual(registryCommand('registry-manifest', ['render'], {}),
    { file: 'rstack', args: ['manifest', 'render'], env: {} });
});

const options = { skip: !process.env.DISCOVERY_BIN_DIR && !process.env.DISCOVERY_LIVE };

const publication = new URL('./fixtures/publication/evidence.jsonld', import.meta.url);

test('the standalone publication preserves the official v0.59.0 bytes', async () => {
  const bytes = await readFile(publication);
  assert.equal(createHash('sha256').update(bytes).digest('hex'),
    'be388f8ed28a9baaaa7a10e59f169047da3a652bfe9c480874803f2ab84cb565');
});

test('optional DCAT 3 and DSP 2025-1 catalogs are served on their standard wire routes unchanged', async t => {
  const dcat = Buffer.from('{"@type":"dcat:Catalog"}\n');
  const dsp = Buffer.from('{"@type":"Catalog","participantId":"urn:dsp:partner"}\n');
  const expectedDcat = Buffer.from(dcat);
  const expectedDsp = Buffer.from(dsp);
  const { originUrl, dcatUrl, dspUrl, dspPath, close } = await startPublication({ dcat, dsp });
  t.after(close);
  dcat.fill(0);
  dsp.fill(0);
  assert.equal(dcatUrl, new URL('/dcat.jsonld', originUrl).href);
  assert.equal(dspUrl, new URL('/', originUrl).origin);
  assert.equal(dspPath, '/dsp');
  const dcatResponse = await fetch(dcatUrl);
  assert.equal(dcatResponse.headers.get('content-type'), 'application/ld+json');
  assert.deepEqual(Buffer.from(await dcatResponse.arrayBuffer()), expectedDcat);
  const versionResponse = await fetch(dspUrl + '/.well-known/dspace-version');
  assert.equal(versionResponse.headers.get('content-type'), 'application/json');
  assert.deepEqual(await versionResponse.json(), {
    protocolVersions: [{ binding: 'HTTPS', path: '/dsp', version: '2025-1' }],
  });
  const dspResponse = await fetch(dspUrl + '/dsp/catalog/request', { method: 'POST' });
  assert.equal(dspResponse.headers.get('content-type'), 'application/json');
  assert.deepEqual(Buffer.from(await dspResponse.arrayBuffer()), expectedDsp);
  const evidence = await fetch(originUrl);
  assert.equal(evidence.headers.get('content-type'),
    'application/ld+json;profile="https://registrystack.org/discovery/profile/v1"');
  assert.deepEqual(Buffer.from(await evidence.arrayBuffer()), await readFile(publication));
  assert.equal((await fetch(dcatUrl, { method: 'POST' })).status, 404);
});

test('real Discovery indexes the exact tutorial publication and resolves adult status', options, async t => {
  const { url, originUrl, close } = await startDiscovery();
  t.after(close);
  const bytes = await readFile(publication);
  assert.equal((await fetch(new URL('/dcat.jsonld', originUrl))).status, 404);
  assert.deepEqual(Buffer.from(await (await fetch(originUrl)).arrayBuffer()), bytes);
  const resolution = await fetch(url + '/v1/evidence-types/resolve', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      requirementId: 'urn:example:requirement:adult-status',
      jurisdiction: 'https://publications.europa.eu/resource/authority/territory/DEU',
    }),
  });
  assert.equal(resolution.status, 200);
  const { alternatives, mappingRevision } = await resolution.json();
  assert.match(mappingRevision, /^sha256:/);
  assert.deepEqual(alternatives[0].evidenceTypeIds, ['urn:example:evidence-type:adult-status']);
  const params = new URLSearchParams({ serviceKind: 'evidence', evidenceType: alternatives[0].evidenceTypeIds[0] });
  const response = await fetch(url + '/v1/services?' + params);
  assert.equal(response.status, 200);
  const { items, catalogRevision } = await response.json();
  assert.match(catalogRevision, /^sha256:/);
  assert.equal(items.length, 1);
  const [service] = items;
  assert.equal(service.originUrl, originUrl);
  assert.equal(service.originContentDigest, 'sha256:' + createHash('sha256').update(bytes).digest('hex'));
  assert.equal(service.bindingId, JSON.parse(bytes).services[0].bindingId);
  assert.equal(service.endpointUrl, 'https://evidence.example.org');
  await close();
  await assert.rejects(fetch(url + '/ready'), /fetch failed/);
  await assert.rejects(fetch(originUrl), /fetch failed/);
});

test('failed packaging releases the temporary project', options, async t => {
  const { DISCOVERY_BIN_DIR, DISCOVERY_SCRATCH } = process.env;
  const scratch = await mkdtemp(join(DISCOVERY_SCRATCH || tmpdir(), 'discovery-test-'));
  t.after(async () => {
    if (DISCOVERY_BIN_DIR) process.env.DISCOVERY_BIN_DIR = DISCOVERY_BIN_DIR;
    else delete process.env.DISCOVERY_BIN_DIR;
    if (DISCOVERY_SCRATCH) process.env.DISCOVERY_SCRATCH = DISCOVERY_SCRATCH;
    else delete process.env.DISCOVERY_SCRATCH;
    await rmdir(scratch);
  });
  process.env.DISCOVERY_BIN_DIR = scratch;
  process.env.DISCOVERY_SCRATCH = scratch;
  await assert.rejects(startDiscovery(), { code: 'ENOENT' });
  assert.deepEqual(await readdir(scratch), []);
});
