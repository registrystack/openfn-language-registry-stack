// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import source from './fixtures/services.json' with { type: 'json' };
import { runRegistry, startDiscovery } from './live.mjs';
import { runWorkflow } from './workflow.mjs';

const digest = bytes => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
const contract = 'https://registry.example/contracts/1.0.0-draft/openapi.yaml';
const examples = {
  openspp: {
    operationId: 'lookupIndividuals', method: 'POST', path: '/v1/collections/individuals/lookup',
    collectionId: 'individuals', registry: 'https://registry.example/registries/social',
    contract, capability: 'lookup', view: 'individual-status', selector: 'by-external-id',
  },
  opencrvs: {
    operationId: 'lookupBirthRegistrations', method: 'POST', path: '/v1/collections/birth-registrations/lookup',
    collectionId: 'birth-registrations', registry: 'https://registry.example/registries/civil',
    contract, capability: 'lookup', view: 'birth-summary', selector: 'by-tracking-id',
  },
  dhis2: {
    operationId: 'searchPeopleSummary', method: 'POST', path: '/v1/collections/people-summary/search',
    collectionId: 'people-summary', registry: 'https://registry.example/registries/people',
    contract, capability: 'search', view: 'person-summary', search: 'by-org-unit',
  },
};

// Tiny local contracts keep the journey runnable with binaries alone. Set
// ADAPTER_EXAMPLES_DIR to exercise the full generated Registry Adapter documents.
async function document(id, operation) {
  if (process.env.ADAPTER_EXAMPLES_DIR) {
    return readFile(join(process.env.ADAPTER_EXAMPLES_DIR, id + '-consultation/generated/openapi.json'));
  }
  const responses = { '200': { description: 'Success' } };
  return Buffer.from(JSON.stringify({
    openapi: '3.1.0', info: { title: id, version: '1.0.0' }, servers: [{ url: '/govstack/registries' }],
    paths: {
      [operation.path]: { post: { operationId: operation.operationId, responses } },
      '/v1/capabilities': { get: { operationId: 'getCallerCapabilities', responses } },
    },
  }));
}

async function provider(t, operation) {
  let revoked = false;
  const requests = [];
  const { collectionId, registry, capability, view, operationId, selector, search } = operation;
  const entry = { family: 'consultation', contract, capability, view, operationId,
    ...(selector ? { selectors: [selector] } : { searches: [search] }) };
  const server = createServer((req, res) => {
    requests.push(req.method + ' ' + req.url);
    const visible = !revoked && req.headers.authorization === 'Bearer synthetic-reader';
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ collections: visible ? [{ collectionId, registry, operations: [entry] }] : [] }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return {
    endpointUrl: 'http://127.0.0.1:' + server.address().port + '/govstack/registries',
    requests, revoke: () => { revoked = true; },
  };
}

test('OpenFn browses OpenSPP, OpenCRVS and DHIS2 operations and checks each requester without calling a record API',
  { skip: process.env.DISCOVERY_CATALOG_LIVE !== '1' }, async t => {
    const scratch = await mkdtemp(join(process.env.DISCOVERY_SCRATCH || tmpdir(), 'operations-'));
    t.after(() => rm(scratch, { recursive: true, force: true }));
    const project = structuredClone(source);
    project.catalog.description = 'Three consultation services and a public directory of health regions.';
    project.datasets.push({
      id: 'individuals', title: 'Individuals', description: 'Individual registration status.', entities: [],
    });
    project.dataServices.push({
      id: 'openspp', iri: 'https://health.example.org/services/openspp', title: 'OpenSPP',
      description: 'Look up an individual’s registration status by external ID.',
      servesDatasets: ['individuals'],
    });
    const file = join(scratch, 'services.json');
    const args = ['render', file, '--artifact-format', 'catalog'];
    const approved = [];
    for (const [id, operation] of Object.entries(examples)) {
      const service = project.dataServices.find(row => row.id === id);
      const api = await provider(t, operation);
      service.endpointUrl = api.endpointUrl;
      const bytes = await document(id, operation);
      const spec = join(scratch, id + '.json');
      await writeFile(spec, bytes);
      args.push('--openapi', id + '=' + spec, '--operation', id + '=' + operation.operationId);
      approved.push({ service, api, operation: { ...operation, openapiDigest: digest(bytes) } });
    }
    await writeFile(file, JSON.stringify(project));
    const manifest = await runRegistry('registry-manifest', args);
    const directory = await startDiscovery({ manifest });
    t.after(directory.close);
    const browse = { mode: 'participants', baseUrl: directory.url, development: true };
    const [participant] = await runWorkflow(browse, 'listParticipants');
    assert.equal(participant.serviceCount, 4);
    assert.equal(participant.participantId, source.catalog.participantId);
    const records = await runWorkflow(browse, 'listServices');
    for (const { service, api, operation } of approved) {
      const [record] = records.filter(row => row.serviceId === service.iri && row.originId === 'example-manifest');
      const { recordId } = record;
      const detail = await runWorkflow(browse, 'listOperations', recordId);
      assert.equal(detail.openapiDigest, operation.openapiDigest);
      const { operationId, method, path } = operation;
      assert.deepEqual(detail.operations, [{ operationId, method, path }]);
      assert.deepEqual(api.requests, []);
      const config = {
        ...browse, mode: 'consultation', token: 'synthetic-reader', operation,
        service: {
          recordId, serviceId: service.iri, endpointUrl: api.endpointUrl,
          originId: 'example-manifest', originUrl: directory.manifestUrl,
          participantId: source.catalog.participantId, originContentDigest: digest(manifest),
        },
      };
      const check = changes => runWorkflow({ ...config, ...changes }, 'checkAccess');
      assert.deepEqual(await check(), { status: 'visible', reason: 'matched' });
      assert.deepEqual(await check({ token: 'synthetic-other' }), { status: 'unknown', reason: 'not-listed' });
      assert.deepEqual(await check({ operation: { ...operation, openapiDigest: digest('other') } }),
        { status: 'unknown', reason: 'stale' });
      api.revoke();
      assert.deepEqual(await check(), { status: 'unknown', reason: 'not-listed' });
      assert.deepEqual(api.requests, Array(3).fill('GET /govstack/registries/v1/capabilities'));
    }
  });

// The standalone OpenSPP example has its own publisher and advertises only
// Lookup. Exercise its checked-in publication without contacting the provider.
test('the OpenSPP publication preserves the social registry and its selected operation',
  { skip: process.env.DISCOVERY_CATALOG_LIVE !== '1' || !process.env.ADAPTER_EXAMPLES_DIR }, async t => {
    const example = join(process.env.ADAPTER_EXAMPLES_DIR, 'openspp-consultation');
    const spec = join(example, 'generated/openapi.json');
    const manifest = await runRegistry('registry-manifest', [
      'render', join(example, 'manifest.json'), '--artifact-format', 'catalog',
      '--openapi', 'openspp=' + spec, '--operation', 'openspp=lookupIndividuals',
    ]);
    const directory = await startDiscovery({ manifest });
    t.after(directory.close);
    const browse = { mode: 'participants', baseUrl: directory.url, development: true };
    const records = await runWorkflow(browse, 'listServices');
    const published = records.filter(row => row.originId === 'example-manifest');
    assert.equal(published.length, 1);
    const [record] = published;
    assert.equal(record.participantId, 'https://social.example.org/office');
    assert.equal(record.serviceId, 'https://social.example.org/services/openspp');
    assert.equal(record.endpointUrl, 'https://adapter.example.org/govstack/registries');
    assert.equal(record.originContentDigest, digest(manifest));
    const detail = await runWorkflow(browse, 'listOperations', record.recordId);
    assert.equal(detail.openapiDigest, digest(await readFile(spec)));
    const { operationId, method, path } = examples.openspp;
    assert.deepEqual(detail.operations, [{ operationId, method, path }]);
  });
