// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { checkAccess, getPublicService, listOperations, listParticipants, listServices, metadata } from '../src/index.js';

const digest = 'sha256:' + '1'.repeat(64);
const spec = 'sha256:' + '2'.repeat(64);
const operation = {
  operationId: 'lookupBirthRegistrations', method: 'POST', path: '/v1/collections/birth-registrations/lookup',
};
const match = {
  operationId: operation.operationId, family: 'consultation', capability: 'lookup',
  contract: 'https://registry.example/contracts/1.0.0-draft/openapi.yaml',
  view: 'birth-summary', selectors: ['by-tracking-id'],
};
const collection = {
  collectionId: 'birth-registrations', registry: 'https://registry.example/registries/civil', operations: [match],
};
const approved = {
  ...operation, openapiDigest: spec, collectionId: collection.collectionId, registry: collection.registry,
  contract: match.contract, capability: match.capability, view: match.view, selector: match.selectors[0],
};
async function fixture(t) {
  const calls = [];
  const signals = { status: 200, cache: 'no-store', granted: true };
  async function listen(handler) {
    const server = createServer(handler);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => server.close());
    return 'http://127.0.0.1:' + server.address().port;
  }
  const provider = await listen((req, res) => {
    calls.push('provider');
    assert.equal(req.method, 'GET');
    assert.equal(req.url, '/govstack/registries/v1/capabilities');
    assert.ok(!req.headers.cookie && !req.headers['x-road-client']);
    assert.ok(req.headers.authorization?.startsWith('Bearer '));
    const visible = signals.granted && req.headers.authorization === 'Bearer synthetic-reader';
    res.writeHead(signals.status, {
      'content-type': 'application/json', 'cache-control': signals.cache, location: '/redirect',
    }).end(signals.body ?? JSON.stringify({ collections: visible ? [collection] : [] }));
  });
  const participant = {
    originId: 'ministry', originUrl: 'https://health.example.org/catalog.json', participantId: 'urn:example:ministry',
    publisher: 'Ministry', originContentDigest: digest, serviceCount: 1,
  };
  const pin = {
    originId: participant.originId, originUrl: participant.originUrl, participantId: participant.participantId,
    originContentDigest: digest, recordId: 'urn:example:record:birth', serviceId: 'urn:example:birth',
    endpointUrl: provider + '/govstack/registries',
  };
  const record = { ...pin, serviceKind: 'data-service', publisher: participant.publisher, title: 'Birth registry',
    originFetchedAt: '2026-01-01T00:00:00Z' };
  const listing = { recordId: pin.recordId, serviceId: pin.serviceId, originContentDigest: digest,
    openapiDigest: spec, items: [{ ...operation }] };
  const baseUrl = await listen((req, res) => {
    assert.ok(!req.headers.authorization && !req.headers.cookie);
    assert.equal(req.method, 'GET');
    const { pathname } = new URL(req.url, 'http://localhost');
    calls.push(pathname);
    const routes = {
      '/v1/catalog': { items: [record] }, '/v1/participants': { items: [participant] },
      '/v1/operations': listing,
    };
    assert.ok(routes[pathname]);
    res.writeHead(200, { 'content-type': 'application/json' })
      .end(JSON.stringify({ catalogRevision: signals.revision ?? digest, ...routes[pathname] }));
  });
  const browse = { mode: 'participants', baseUrl, development: true };
  const config = { ...browse, mode: 'consultation', token: 'synthetic-reader', service: pin, operation: approved };
  const run = async (configuration = config) => (await checkAccess()({ configuration, data: { url: 'ignored' } })).data;
  return { config, browse, calls, signals, run, listing, record };
}

test('public participant groups and on-demand operations are independent of provider credentials', async t => {
  const { browse, calls, config, record } = await fixture(t);
  const tree = await metadata(browse);
  assert.equal(tree.children[0].children[0].name, record.recordId);
  assert.equal(tree.children[0].name, record.originId);
  assert.equal(calls.length, 2);
  await assert.rejects(metadata({ ...browse, filters: { originId: 'unexpected' } }), /filters/);
  const filtered = await metadata({ ...browse, filters: { originId: record.originId } });
  assert.deepEqual(filtered, tree);
  assert.equal((await listParticipants()({ configuration: browse })).data[0].serviceCount, 1);
  assert.deepEqual((await listServices({ originId: record.originId })({ configuration: browse })).data, [record]);
  const detail = await listOperations({ recordId: record.recordId })({ configuration: browse });
  assert.deepEqual(detail.data.operations, [operation]);
  assert.equal(detail.data.openapiDigest, spec);
  assert.ok(!calls.includes('provider'));
  const before = calls.length;
  assert.deepEqual((await metadata(config)).children, []);
  for (const step of [listServices(), listParticipants(), listOperations({ recordId: record.recordId }), getPublicService()]) {
    await assert.rejects(step({ configuration: config }));
  }
  assert.equal(calls.length, before);
});

test('visibility belongs to this connection only, changes on revocation and never invokes the lookup', async t => {
  const { config, run, calls, signals } = await fixture(t);
  const seen = { status: 'visible', reason: 'matched' };
  assert.deepEqual(await run(), seen);
  assert.deepEqual(await run({ ...config, token: 'synthetic-other' }), { status: 'unknown', reason: 'not-listed' });
  signals.revision = 'sha256:' + 'a'.repeat(64);
  assert.deepEqual(await run(), seen);
  signals.granted = false;
  assert.equal((await run()).status, 'unknown');
  assert.deepEqual(calls, Array(4).fill(['/v1/catalog', '/v1/operations', 'provider']).flat());
});

test('a stale selection or a changed provider never receives a credential', async t => {
  const { calls, record, run, listing } = await fixture(t);
  for (const target of [record, listing, listing.items[0]]) {
    const fields = target === record ? ['originId', 'participantId', 'originUrl', 'originContentDigest', 'endpointUrl', 'serviceId']
      : target === listing ? ['openapiDigest', 'catalogRevision'] : ['method', 'path', 'operationId'];
    for (const field of fields) {
      const prior = target[field];
      target[field] = field === 'method' ? 'GET' : field.includes('Digest') || field === 'catalogRevision'
        ? 'sha256:' + '4'.repeat(64) : prior + '-changed';
      assert.equal((await run()).status, 'unknown', field);
      if (prior === undefined) delete target[field];
      else target[field] = prior;
    }
  }
  assert.ok(!calls.includes('provider'));
});

test('unknown is distinct from a grant or denial, including when provider responses are unusable', async t => {
  const { signals, run, calls, config } = await fixture(t);
  for (const status of [301, 401, 403, 404, 429, 503]) {
    signals.status = status;
    assert.equal((await run()).status, 'unknown');
  }
  signals.status = 200;
  signals.cache = 'public';
  assert.equal((await run()).status, 'unknown');
  signals.cache = 'no-store';
  signals.body = 'invalid untrusted output';
  assert.deepEqual(await run(), { status: 'unknown', reason: 'invalid-response' });
  const count = calls.length;
  for (const fields of [{ token: '' }, { token: 'two words' }, { headers: {} }, { development: null },
    { operation: { ...approved, method: 'GET' } }, { service: { ...config.service, endpointUrl: config.baseUrl } }]) {
    await assert.rejects(run({ ...config, ...fields }));
  }
  assert.equal(calls.length, count);
});
