// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { checkAccess, getPublicService, listOperations, listParticipants, listServices, metadata } from '../src/index.js';

const digest = 'sha256:' + '1'.repeat(64);
const spec = 'sha256:' + '2'.repeat(64);
const contractUrl = 'https://health.example.org/openapi/birth.json';
const dspProfile = 'https://w3id.org/dspace/2025/1';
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
    originId: 'ministry', originUrl: 'https://health.example.org/dcat.jsonld', sourceKind: 'dcat',
    publisher: 'Ministry', publisherId: 'https://health.example.org/ministry',
    originContentDigest: digest, serviceCount: 1, datasetCount: 1,
  };
  const pin = {
    originId: participant.originId, originUrl: participant.originUrl,
    publisher: participant.publisher, publisherId: participant.publisherId,
    originContentDigest: digest, recordId: 'urn:example:record:birth', serviceId: 'urn:example:birth',
    endpointUrl: provider + '/govstack/registries',
  };
  const record = { ...pin, serviceKind: 'data-service', title: 'Birth registry',
    endpointDescription: contractUrl, conformsTo: [], originFetchedAt: '2026-01-01T00:00:00Z' };
  const listing = { recordId: pin.recordId, serviceId: pin.serviceId, originContentDigest: digest,
    contractUrl, openapiDigest: spec, items: [{ ...operation }] };
  const baseUrl = await listen((req, res) => {
    assert.ok(!req.headers.authorization && !req.headers.cookie);
    assert.equal(req.method, 'GET');
    const { pathname } = new URL(req.url, 'http://localhost');
    calls.push(pathname);
    const routes = {
      '/v1/catalog': { items: signals.withdrawn ? [] : signals.catalogItems ?? [record] },
      '/v1/participants': { items: signals.participants ?? [participant] },
      '/v1/operations': listing,
    };
    assert.ok(routes[pathname]);
    res.writeHead(200, { 'content-type': 'application/json' })
      .end(JSON.stringify({ catalogRevision: signals.revision ?? digest, ...routes[pathname] }));
  });
  const browse = { mode: 'participants', baseUrl, development: true };
  const config = { ...browse, mode: 'consultation', token: 'synthetic-reader', service: pin, operation: approved };
  const run = async (configuration = config) => (await checkAccess()({ configuration, data: { url: 'ignored' } })).data;
  return { config, browse, calls, signals, run, listing, record, participant };
}

test('public participant groups and on-demand operations are independent of provider credentials', async t => {
  const { browse, calls, config, record } = await fixture(t);
  const tree = await metadata(browse);
  assert.equal(tree.children[0].children[0].name, record.recordId);
  assert.equal(tree.children[0].name, record.originId);
  assert.equal(tree.children[0].label, 'Ministry (ministry)');
  assert.equal(calls.length, 2);
  await assert.rejects(metadata({ ...browse, filters: { originId: 'unexpected' } }), /filters/);
  const filtered = await metadata({ ...browse, filters: { originId: record.originId } });
  assert.deepEqual(filtered, tree);
  assert.equal((await listParticipants()({ configuration: browse })).data[0].serviceCount, 1);
  assert.deepEqual((await listServices({ originId: record.originId })({ configuration: browse })).data, [record]);
  const detail = await listOperations({ recordId: record.recordId })({ configuration: browse });
  assert.deepEqual(detail.data.operations, [operation]);
  assert.equal(detail.data.openapiDigest, spec);
  assert.equal(detail.data.contractUrl, contractUrl);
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

test('a stale selection, publisher change, contract-only change, withdrawn record or DSP connector never receives a credential', async t => {
  const { calls, record, run, listing, signals, config } = await fixture(t);
  for (const target of [record, listing, listing.items[0]]) {
    const fields = target === record
      ? ['originId', 'publisher', 'publisherId', 'originUrl', 'originContentDigest', 'endpointUrl', 'serviceId']
      : target === listing ? ['openapiDigest', 'catalogRevision'] : ['method', 'path', 'operationId'];
    for (const field of fields) {
      const prior = target[field];
      target[field] = field === 'method' ? 'GET' : field.includes('Digest') || field === 'catalogRevision'
        ? 'sha256:' + '4'.repeat(64) : prior + '-changed';
      const result = await run();
      assert.equal(result.status, 'unknown', field);
      if (field === 'openapiDigest' || field === 'publisher' || field === 'publisherId') {
        assert.equal(result.reason, 'stale', field);
      }
      if (prior === undefined) delete target[field];
      else target[field] = prior;
    }
  }
  // Removing or adding publisher claims forces explicit reapproval.
  delete record.publisher;
  assert.deepEqual(await run(), { status: 'unknown', reason: 'stale' });
  record.publisher = 'Ministry';
  record.participantId = 'urn:dsp:added';
  assert.deepEqual(await run(), { status: 'unknown', reason: 'stale' });
  delete record.participantId;
  // Optional contractUrl pin detects contract URL changes.
  assert.deepEqual(await run({ ...config, operation: { ...approved, contractUrl: 'https://other.example.org/openapi.json' } }),
    { status: 'unknown', reason: 'stale' });
  // Absent operationId is browsable via listOperations, never matched by consultation.
  delete listing.items[0].operationId;
  assert.deepEqual(await run(), { status: 'unknown', reason: 'stale' });
  listing.items[0].operationId = operation.operationId;
  // Withdrawn record stops before provider contact.
  signals.withdrawn = true;
  assert.deepEqual(await run(), { status: 'unknown', reason: 'directory' });
  signals.withdrawn = false;
  // DSP connector can never pass consultation approval.
  signals.catalogItems = [{ ...record, serviceKind: 'dsp-connector', participantId: 'urn:dsp:ministry', conformsTo: [dspProfile] }];
  assert.deepEqual(await run(), { status: 'unknown', reason: 'directory' });
  signals.catalogItems = [{ ...record, conformsTo: [dspProfile] }];
  assert.deepEqual(await run(), { status: 'unknown', reason: 'directory' });
  delete signals.catalogItems;
  assert.ok(!calls.includes('provider'));
});

test('participant metadata renders readable labels when publisher or participantId are absent and keeps origins distinct', async t => {
  const { browse, signals, participant, record } = await fixture(t);
  const noPublisher = {
    originId: 'independent', originUrl: 'https://ind.example.org/dcat.jsonld', sourceKind: 'dcat',
    originContentDigest: digest, serviceCount: 0, datasetCount: 0,
  };
  const publisherIdOnly = {
    originId: 'id-only', originUrl: 'https://id.example.org/dcat.jsonld', sourceKind: 'dcat',
    publisherId: 'https://id.example.org/org', originContentDigest: digest, serviceCount: 0, datasetCount: 0,
  };
  const dspOrigin = {
    originId: 'partner-dsp', originUrl: 'https://dsp.example.org/catalog.jsonld', sourceKind: 'dsp',
    publisher: 'Partner', participantId: 'urn:dsp:partner', originContentDigest: digest, serviceCount: 1, datasetCount: 1,
  };
  const duplicatePublisher = { ...participant, originId: 'ministry-mirror', serviceCount: 0 };
  signals.participants = [participant, duplicatePublisher, publisherIdOnly, noPublisher, dspOrigin];
  signals.catalogItems = [record];
  const tree = await metadata(browse);
  assert.deepEqual(tree.children.map(node => [node.name, node.label]), [
    ['ministry', 'Ministry (ministry)'],
    ['ministry-mirror', 'Ministry (ministry-mirror)'],
    ['id-only', 'https://id.example.org/org (id-only)'],
    ['independent', 'independent'],
    ['partner-dsp', 'Partner (urn:dsp:partner, partner-dsp)'],
  ]);
  assert.ok(tree.children.every(node => !node.label.includes('undefined')));

  // A DCAT 3 portal catalog may publish a service with a distinct per-service
  // dct:publisher claim (on another agency's behalf) or add one when the
  // catalog omits dct:publisher.
  const portalOrigin = {
    originId: 'portal', originUrl: 'https://portal.example.org/catalog.jsonld', sourceKind: 'dcat',
    publisher: 'National Portal', publisherId: 'https://portal.example.org/org',
    originContentDigest: digest, serviceCount: 1, datasetCount: 0,
  };
  const agencyService = {
    ...record,
    recordId: 'urn:example:record:agency-birth',
    originId: 'portal', originUrl: portalOrigin.originUrl,
    publisher: 'Civil Agency', publisherId: 'https://civil.example.org/org',
  };
  const unattributedOrigin = {
    originId: 'unattributed', originUrl: 'https://open.example.org/catalog.jsonld', sourceKind: 'dcat',
    originContentDigest: digest, serviceCount: 1, datasetCount: 0,
  };
  const attributedService = {
    ...record,
    recordId: 'urn:example:record:attributed-birth',
    originId: 'unattributed', originUrl: unattributedOrigin.originUrl,
    publisher: 'Local Office', publisherId: 'https://local.example.org/org',
  };
  signals.participants = [portalOrigin, unattributedOrigin];
  signals.catalogItems = [agencyService, attributedService];
  const multiAgencyTree = await metadata(browse);
  assert.equal(multiAgencyTree.children.length, 2);
  assert.equal(multiAgencyTree.children[0].children[0].name, agencyService.recordId);
  assert.equal(multiAgencyTree.children[1].children[0].name, attributedService.recordId);
  assert.match(multiAgencyTree.children[0].children[0].label, /Civil Agency/);
  assert.match(multiAgencyTree.children[1].children[0].label, /Local Office/);
  agencyService.publisher = portalOrigin.publisher;
  const sameNameTree = await metadata(browse);
  assert.ok(sameNameTree.children[0].children[0].label.includes(agencyService.publisherId));
});

test('native OpenSPP API is browsable as ordinary data-service and never accepted by consultation mode', async t => {
  const { browse, signals, calls, config } = await fixture(t);
  const opensppContract = 'https://openspp.example.org/openapi.json';
  const opensppRecord = {
    recordId: 'urn:example:record:openspp-native', serviceId: 'https://openspp.example.org/services/api-v2',
    serviceKind: 'data-service', title: 'OpenSPP Native API v2',
    originId: 'social-registry', originUrl: 'https://openspp.example.org/dcat.jsonld',
    originContentDigest: digest, endpointUrl: 'https://openspp.example.org/api/v2/spp',
    endpointDescription: opensppContract, conformsTo: [],
  };
  signals.catalogItems = [opensppRecord];
  const listed = (await listServices()({ configuration: browse })).data;
  assert.deepEqual(listed, [opensppRecord]);
  const before = calls.length;
  await assert.rejects(checkAccess()({ configuration: {
    ...config,
    service: {
      recordId: opensppRecord.recordId, serviceId: opensppRecord.serviceId,
      originId: opensppRecord.originId, originUrl: opensppRecord.originUrl,
      originContentDigest: digest, endpointUrl: opensppRecord.endpointUrl,
    },
    operation: {
      ...approved, path: '/api/v2/spp/Individual/{id}', method: 'GET',
    },
  } }));
  assert.equal(calls.length, before);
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
