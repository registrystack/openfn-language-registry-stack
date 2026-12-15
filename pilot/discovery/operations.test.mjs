// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { metadata } from '../../packages/registry-discovery/src/index.js';
import source from './fixtures/services.json' with { type: 'json' };
import { renderDcat, selectOpenApi, startDiscovery } from './live.mjs';
import { runWorkflow } from './workflow.mjs';

const digest = bytes => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
const contract = 'https://registry.example/contracts/1.0.0-draft/openapi.yaml';
const dspProfile = 'https://w3id.org/dspace/2025/1';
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

async function mockDirectory(t, state) {
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const reply = (body, status = 200) =>
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    const revision = state.catalogRevision;
    const builtAt = '2026-01-01T00:00:00Z';
    if (url.pathname === '/v1/catalog') {
      const recordId = url.searchParams.get('recordId');
      const serviceId = url.searchParams.get('serviceId');
      const originId = url.searchParams.get('originId');
      const participantId = url.searchParams.get('participantId');
      const serviceKind = url.searchParams.get('serviceKind');
      const items = state.catalog.filter(row =>
        (!recordId || row.recordId === recordId) &&
        (!serviceId || row.serviceId === serviceId) &&
        (!originId || row.originId === originId) &&
        (!participantId || row.participantId === participantId) &&
        (!serviceKind || row.serviceKind === serviceKind));
      return reply({ catalogRevision: revision, builtAt, items });
    }
    if (url.pathname === '/v1/participants') {
      const originId = url.searchParams.get('originId');
      const participantId = url.searchParams.get('participantId');
      const items = state.participants.filter(row =>
        (!originId || row.originId === originId) &&
        (!participantId || row.participantId === participantId));
      return reply({ catalogRevision: revision, builtAt, items });
    }
    if (url.pathname === '/v1/operations') {
      const recordId = url.searchParams.get('recordId');
      const detail = state.operations.get(recordId);
      if (!detail) return reply({}, 404);
      return reply({ catalogRevision: revision, builtAt, ...detail });
    }
    return reply({}, 404);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return 'http://127.0.0.1:' + server.address().port;
}

test('OpenFn handles independent DCAT services, unnamed operations, claim and contract staleness, multi-origin ambiguity, DSP connectors and native OpenSPP APIs', async t => {
  const originDigest = digest('independent-dcat-bytes');
  const mirrorDigest = digest('mirror-dcat-bytes');
  const opensppDigest = digest('openspp-adapter-openapi');
  const nativeDigest = digest('openspp-native-openapi');
  const sharedRegionsDigest = digest('shared-regions-openapi');
  const api = await provider(t, examples.openspp);

  const publicApiCalls = [];
  const publicServer = createServer((req, res) => {
    publicApiCalls.push(req.url);
    res.writeHead(req.url === '/v1/regions' ? 200 : 404, { 'content-type': 'application/json' })
      .end(JSON.stringify([{ code: 'N', name: 'North' }]));
  });
  publicServer.listen(0, '127.0.0.1');
  await once(publicServer, 'listening');
  t.after(() => publicServer.close());
  const publicEndpoint = 'http://127.0.0.1:' + publicServer.address().port;

  // 1. Independent DCAT 3 Adapter Consultation service with no participantId and no description.
  const adapterContractUrl = 'https://social.example.org/openapi/openspp-adapter.json';
  const adapterRecord = {
    recordId: 'urn:example:record:openspp-adapter',
    serviceId: 'https://social.example.org/services/openspp-adapter',
    serviceKind: 'data-service',
    title: 'OpenSPP consultation adapter',
    publisher: 'Social Registry Office',
    publisherId: 'https://social.example.org/office',
    endpointUrl: api.endpointUrl,
    endpointDescription: adapterContractUrl,
    conformsTo: [],
    originId: 'social-dcat',
    originUrl: 'https://social.example.org/dcat.jsonld',
    originContentDigest: originDigest,
    originFetchedAt: '2026-01-01T00:00:00Z',
  };

  // 2. Native OpenSPP REST API (not an Adapter Consultation mount).
  const nativeContractUrl = 'https://openspp.example.org/openapi/v2.json';
  const nativeOpenSppRecord = {
    recordId: 'urn:example:record:openspp-native',
    serviceId: 'https://openspp.example.org/services/api-v2',
    serviceKind: 'data-service',
    title: 'OpenSPP Native API v2',
    endpointUrl: 'https://openspp.example.org/api/v2/spp',
    endpointDescription: nativeContractUrl,
    conformsTo: [],
    originId: 'openspp-native',
    originUrl: 'https://openspp.example.org/dcat.jsonld',
    originContentDigest: originDigest,
    originFetchedAt: '2026-01-01T00:00:00Z',
  };

  // 3. Same serviceId IRI published by two distinct origins.
  const sharedServiceId = 'https://shared.example.org/services/regions';
  const regionsOriginA = {
    recordId: 'urn:example:record:regions-a',
    serviceId: sharedServiceId,
    serviceKind: 'data-service',
    title: 'Health regions',
    publisher: 'Ministry of Health',
    endpointUrl: publicEndpoint,
    endpointDescription: 'https://regions-a.example.org/openapi.json',
    conformsTo: [],
    originId: 'regions-primary',
    originUrl: 'https://regions-a.example.org/dcat.jsonld',
    originContentDigest: originDigest,
    originFetchedAt: '2026-01-01T00:00:00Z',
  };
  const regionsOriginB = {
    recordId: 'urn:example:record:regions-b',
    serviceId: sharedServiceId,
    serviceKind: 'data-service',
    title: 'Health regions',
    publisher: 'Ministry of Health',
    endpointUrl: publicEndpoint,
    conformsTo: [],
    originId: 'regions-mirror',
    originUrl: 'https://regions-b.example.org/dcat.jsonld',
    originContentDigest: mirrorDigest,
    originFetchedAt: '2026-01-01T00:00:00Z',
  };

  // 4. DSP connector in the same mixed catalog.
  const dspRecord = {
    recordId: 'urn:example:record:dsp-partner',
    serviceId: 'https://partner.example.org/dsp/connector',
    serviceKind: 'dsp-connector',
    title: 'Partner Dataspace Connector',
    publisher: 'Partner Authority',
    participantId: 'urn:dsp:partner:authority',
    endpointUrl: publicEndpoint,
    conformsTo: [dspProfile],
    originId: 'partner-dsp',
    originUrl: 'https://partner.example.org/dsp/catalog.jsonld',
    originContentDigest: originDigest,
    originFetchedAt: '2026-01-01T00:00:00Z',
  };

  const state = {
    catalogRevision: digest('rev-1'),
    catalog: [adapterRecord, nativeOpenSppRecord, regionsOriginA, regionsOriginB, dspRecord],
    participants: [
      {
        originId: 'social-dcat', originUrl: adapterRecord.originUrl, originContentDigest: originDigest,
        originFetchedAt: '2026-01-01T00:00:00Z', sourceKind: 'dcat',
        publisher: adapterRecord.publisher, publisherId: adapterRecord.publisherId, serviceCount: 1, datasetCount: 1,
      },
      {
        originId: 'openspp-native', originUrl: nativeOpenSppRecord.originUrl, originContentDigest: originDigest,
        originFetchedAt: '2026-01-01T00:00:00Z', sourceKind: 'dcat', serviceCount: 1, datasetCount: 0,
      },
      {
        originId: 'regions-primary', originUrl: regionsOriginA.originUrl, originContentDigest: originDigest,
        originFetchedAt: '2026-01-01T00:00:00Z', sourceKind: 'dcat', publisher: 'Ministry of Health', serviceCount: 1, datasetCount: 1,
      },
      {
        originId: 'regions-mirror', originUrl: regionsOriginB.originUrl, originContentDigest: mirrorDigest,
        originFetchedAt: '2026-01-01T00:00:00Z', sourceKind: 'dcat', publisher: 'Ministry of Health', serviceCount: 1, datasetCount: 1,
      },
      {
        originId: 'partner-dsp', originUrl: dspRecord.originUrl, originContentDigest: originDigest,
        originFetchedAt: '2026-01-01T00:00:00Z', sourceKind: 'dsp',
        publisher: dspRecord.publisher, participantId: dspRecord.participantId, serviceCount: 1, datasetCount: 1,
      },
    ],
    operations: new Map([
      [adapterRecord.recordId, {
        recordId: adapterRecord.recordId, serviceId: adapterRecord.serviceId, originContentDigest: originDigest,
        contractUrl: adapterContractUrl, openapiDigest: opensppDigest,
        items: [
          { operationId: examples.openspp.operationId, method: examples.openspp.method, path: examples.openspp.path },
          { method: 'GET', path: '/v1/status', summary: 'Unnamed adapter status route' },
        ],
      }],
      [nativeOpenSppRecord.recordId, {
        recordId: nativeOpenSppRecord.recordId, serviceId: nativeOpenSppRecord.serviceId, originContentDigest: originDigest,
        contractUrl: nativeContractUrl, openapiDigest: nativeDigest,
        items: [
          { method: 'GET', path: '/Individual/{id}', summary: 'Read native OpenSPP Individual' },
        ],
      }],
      [regionsOriginA.recordId, {
        recordId: regionsOriginA.recordId, serviceId: regionsOriginA.serviceId, originContentDigest: originDigest,
        contractUrl: regionsOriginA.endpointDescription, openapiDigest: sharedRegionsDigest,
        items: [
          { operationId: 'listRegions', method: 'GET', path: '/v1/regions' },
          { method: 'GET', path: '/v1/status' },
        ],
      }],
    ]),
  };

  const baseUrl = await mockDirectory(t, state);
  const browse = { mode: 'participants', baseUrl, development: true };

  // Distinct origins with identical publisher claims remain visibly separate in listParticipants and metadata.
  const listedParticipants = await runWorkflow(browse, 'listParticipants');
  assert.deepEqual(listedParticipants.map(p => p.originId), [
    'social-dcat', 'openspp-native', 'regions-primary', 'regions-mirror', 'partner-dsp',
  ]);
  const participantTree = await metadata(browse);
  assert.deepEqual(participantTree.children.map(node => [node.name, node.label]), [
    ['social-dcat', 'Social Registry Office (social-dcat)'],
    ['openspp-native', 'openspp-native'],
    ['regions-primary', 'Ministry of Health (regions-primary)'],
    ['regions-mirror', 'Ministry of Health (regions-mirror)'],
    ['partner-dsp', 'Partner Authority (urn:dsp:partner:authority, partner-dsp)'],
  ]);

  // Mixed catalog browse distinguishes data-service from dsp-connector.
  const catalogItems = await runWorkflow({ mode: 'discovery', baseUrl, development: true }, 'listServices');
  assert.equal(catalogItems.find(item => item.recordId === dspRecord.recordId)?.serviceKind, 'dsp-connector');
  assert.equal(catalogItems.find(item => item.recordId === adapterRecord.recordId)?.participantId, undefined);
  assert.equal(catalogItems.find(item => item.recordId === adapterRecord.recordId)?.description, undefined);

  // Native OpenSPP API browses cleanly as ordinary data-service + unnamed OpenAPI operation,
  // and is NEVER accepted as a Registry Adapter Consultation service.
  const nativeOps = await runWorkflow(browse, 'listOperations', nativeOpenSppRecord.recordId);
  assert.deepEqual(nativeOps.operations, [{ method: 'GET', path: '/Individual/{id}', summary: 'Read native OpenSPP Individual' }]);
  assert.equal(nativeOps.contractUrl, nativeContractUrl);
  await assert.rejects(runWorkflow({
    mode: 'consultation', baseUrl, development: true, token: 'synthetic-reader',
    service: {
      recordId: nativeOpenSppRecord.recordId, serviceId: nativeOpenSppRecord.serviceId,
      originId: nativeOpenSppRecord.originId, originUrl: nativeOpenSppRecord.originUrl,
      originContentDigest: originDigest, endpointUrl: nativeOpenSppRecord.endpointUrl,
    },
    operation: { ...examples.openspp, openapiDigest: nativeDigest, path: '/api/v2/spp/Individual/{id}', method: 'GET' },
  }, 'checkAccess'));

  // Ambiguous same serviceId across two origins requires an exact originId match; DSP connectors are refused.
  await assert.rejects(runWorkflow({
    mode: 'discovery', baseUrl, development: true,
    service: {
      serviceId: sharedServiceId, originId: 'unknown-origin', originUrl: regionsOriginA.originUrl,
      originContentDigest: originDigest, publisher: 'Ministry of Health',
      endpointUrl: publicEndpoint, path: '/v1/regions',
    },
  }));
  await assert.rejects(runWorkflow({
    mode: 'discovery', baseUrl, development: true,
    service: {
      serviceId: dspRecord.serviceId, originId: dspRecord.originId, originUrl: dspRecord.originUrl,
      originContentDigest: originDigest, publisher: dspRecord.publisher, participantId: dspRecord.participantId,
      endpointUrl: publicEndpoint, path: '/v1/regions',
    },
  }));
  const publicConfig = {
    mode: 'discovery', baseUrl, development: true,
    service: {
      serviceId: sharedServiceId, originId: 'regions-primary', originUrl: regionsOriginA.originUrl,
      originContentDigest: originDigest, publisher: 'Ministry of Health',
      endpointUrl: publicEndpoint, path: '/v1/regions', openapiDigest: sharedRegionsDigest,
    },
  };
  assert.deepEqual(await runWorkflow(publicConfig), [{ code: 'N', name: 'North' }]);
  state.operations.get(regionsOriginA.recordId).openapiDigest = digest('changed-regions-contract');
  await assert.rejects(runWorkflow(publicConfig), /getPublicService failed/);
  assert.deepEqual(publicApiCalls, ['/v1/regions']);

  // Independent DCAT Consultation check works without participantId and browses unnamed operations cleanly.
  const adapterOps = await runWorkflow(browse, 'listOperations', adapterRecord.recordId);
  assert.equal(adapterOps.operations.length, 2);
  assert.equal(adapterOps.operations[1].operationId, undefined);
  const consultationConfig = {
    mode: 'consultation', baseUrl, development: true, token: 'synthetic-reader',
    service: {
      recordId: adapterRecord.recordId, serviceId: adapterRecord.serviceId,
      originId: adapterRecord.originId, originUrl: adapterRecord.originUrl,
      originContentDigest: originDigest, publisher: adapterRecord.publisher, publisherId: adapterRecord.publisherId,
      endpointUrl: api.endpointUrl,
    },
    operation: { ...examples.openspp, openapiDigest: opensppDigest, contractUrl: adapterContractUrl },
  };
  assert.deepEqual(await runWorkflow(consultationConfig, 'checkAccess'), { status: 'visible', reason: 'matched' });
  assert.equal(api.requests.length, 1);

  // Absent operationId cannot match named selection and never contacts provider.
  const priorOpId = state.operations.get(adapterRecord.recordId).items[0].operationId;
  delete state.operations.get(adapterRecord.recordId).items[0].operationId;
  assert.deepEqual(await runWorkflow(consultationConfig, 'checkAccess'), { status: 'unknown', reason: 'stale' });
  state.operations.get(adapterRecord.recordId).items[0].operationId = priorOpId;

  // Publisher claim change (or removal) invalidates approval before contacting provider.
  adapterRecord.publisher = 'Different Office';
  assert.deepEqual(await runWorkflow(consultationConfig, 'checkAccess'), { status: 'unknown', reason: 'stale' });
  delete adapterRecord.publisher;
  assert.deepEqual(await runWorkflow(consultationConfig, 'checkAccess'), { status: 'unknown', reason: 'stale' });
  adapterRecord.publisher = 'Social Registry Office';

  // Contract-only change (new openapiDigest with identical originContentDigest) returns stale before provider contact.
  state.operations.get(adapterRecord.recordId).openapiDigest = digest('updated-contract-only');
  assert.deepEqual(await runWorkflow(consultationConfig, 'checkAccess'), { status: 'unknown', reason: 'stale' });
  state.operations.get(adapterRecord.recordId).openapiDigest = opensppDigest;

  // Withdrawn record returns directory unknown before provider contact.
  state.catalog = state.catalog.filter(row => row.recordId !== adapterRecord.recordId);
  assert.deepEqual(await runWorkflow(consultationConfig, 'checkAccess'), { status: 'unknown', reason: 'directory' });

  // DSP connector is refused by consultation mode before provider contact.
  const dspConsultation = {
    ...consultationConfig,
    service: {
      recordId: dspRecord.recordId, serviceId: dspRecord.serviceId,
      originId: dspRecord.originId, originUrl: dspRecord.originUrl,
      originContentDigest: originDigest, publisher: dspRecord.publisher, participantId: dspRecord.participantId,
      endpointUrl: api.endpointUrl,
    },
  };
  assert.deepEqual(await runWorkflow(dspConsultation, 'checkAccess'), { status: 'unknown', reason: 'directory' });
  assert.equal(api.requests.length, 1);
});

test('standalone independent DCAT 3 JSON-LD and OpenAPI contract run in Discovery without Registry Manifest',
  { skip: process.env.DISCOVERY_CATALOG_LIVE !== '1' }, async t => {
    const directory = await startDiscovery({ includeDefaultDcat: true });
    t.after(directory.close);
    const browse = { mode: 'participants', baseUrl: directory.url, development: true };
    const [participant] = await runWorkflow(browse, 'listParticipants');
    assert.equal(participant.originId, 'example-dcat');
    assert.equal(participant.sourceKind, 'dcat');
    assert.equal(participant.participantId, undefined);
    assert.equal(participant.publisher, 'Ministry of Health');
    assert.equal(participant.serviceCount, 3);
    const records = await runWorkflow(browse, 'listServices');
    const regions = records.find(row => row.serviceId === 'https://health.example.org/services/regions');
    assert.ok(regions);
    assert.equal(regions.participantId, undefined);
    assert.equal(regions.description, undefined);
    const detail = await runWorkflow(browse, 'listOperations', regions.recordId);
    const statusBytes = await readFile(new URL('./fixtures/status.openapi.json', import.meta.url));
    assert.equal(detail.openapiDigest, digest(statusBytes));
    assert.equal(detail.contractUrl, 'https://regions.example.org/openapi.json');
    assert.ok(detail.operations.some(op => op.operationId === 'listRegions' && op.method === 'GET' && op.path === '/v1/regions'));
    assert.ok(detail.operations.some(op => op.operationId === undefined && op.method === 'GET' && op.path === '/v1/status'));
  });

test('OpenFn browses OpenSPP, OpenCRVS and DHIS2 operations via DCAT 3 and checks each requester without calling a record API',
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
      endpointDescription: 'https://openspp.example.org/openapi.json',
      servesDatasets: ['individuals'],
    });
    const file = join(scratch, 'services.json');
    const contracts = [];
    const approved = [];
    for (const [id, operation] of Object.entries(examples)) {
      const service = project.dataServices.find(row => row.id === id);
      const api = await provider(t, operation);
      service.endpointUrl = api.endpointUrl;
      const fullSpec = join(scratch, id + '.full.json');
      await writeFile(fullSpec, await document(id, operation));
      const selectedBytes = Buffer.from(await selectOpenApi(fullSpec, [operation.operationId], api.endpointUrl));
      contracts.push({ url: service.endpointDescription, bytes: selectedBytes });
      approved.push({
        service, api,
        operation: { ...operation, openapiDigest: digest(selectedBytes), contractUrl: service.endpointDescription },
      });
    }
    await writeFile(file, JSON.stringify(project));
    const dcat = await renderDcat(file);
    const directory = await startDiscovery({ dcat, contracts });
    t.after(directory.close);
    const browse = { mode: 'participants', baseUrl: directory.url, development: true };
    const [participant] = await runWorkflow(browse, 'listParticipants');
    assert.equal(participant.serviceCount, 4);
    assert.equal(participant.sourceKind, 'dcat');
    assert.equal(participant.participantId, undefined);
    assert.equal(participant.publisher, source.catalog.publisher.name);
    assert.equal(participant.publisherId, source.catalog.publisher.iri);
    const records = await runWorkflow(browse, 'listServices');
    for (const { service, api, operation } of approved) {
      const [record] = records.filter(row => row.serviceId === service.iri && row.originId === 'example-dcat');
      const { recordId } = record;
      assert.equal(record.participantId, undefined);
      const detail = await runWorkflow(browse, 'listOperations', recordId);
      assert.equal(detail.openapiDigest, operation.openapiDigest);
      assert.equal(detail.contractUrl, operation.contractUrl);
      const { operationId, method, path } = operation;
      assert.deepEqual(detail.operations, [{ operationId, method, path }]);
      assert.deepEqual(api.requests, []);
      const config = {
        ...browse, mode: 'consultation', token: 'synthetic-reader', operation,
        service: {
          recordId, serviceId: service.iri, endpointUrl: api.endpointUrl,
          originId: 'example-dcat', originUrl: directory.dcatUrl,
          publisher: source.catalog.publisher.name, publisherId: source.catalog.publisher.iri,
          originContentDigest: digest(dcat),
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
test('the OpenSPP publication preserves the social registry and its selected operation via DCAT 3',
  { skip: process.env.DISCOVERY_CATALOG_LIVE !== '1' || !process.env.ADAPTER_EXAMPLES_DIR }, async t => {
    const scratch = await mkdtemp(join(process.env.DISCOVERY_SCRATCH || tmpdir(), 'openspp-'));
    t.after(() => rm(scratch, { recursive: true, force: true }));
    const example = join(process.env.ADAPTER_EXAMPLES_DIR, 'openspp-consultation');
    const manifestDoc = JSON.parse(await readFile(join(example, 'manifest.json'), 'utf8'));
    const contractUrl = manifestDoc.dataServices[0].endpointDescription ?? 'https://adapter.example.org/openapi.json';
    manifestDoc.dataServices[0].endpointDescription = contractUrl;
    const manifestFile = join(scratch, 'manifest.json');
    await writeFile(manifestFile, JSON.stringify(manifestDoc));
    const spec = join(example, 'generated/openapi.json');
    const selectedOpenApi = Buffer.from(await selectOpenApi(spec, ['lookupIndividuals']));
    const dcat = await renderDcat(manifestFile);
    const directory = await startDiscovery({ dcat, contracts: [{ url: contractUrl, bytes: selectedOpenApi }] });
    t.after(directory.close);
    const browse = { mode: 'participants', baseUrl: directory.url, development: true };
    const records = await runWorkflow(browse, 'listServices');
    const published = records.filter(row => row.originId === 'example-dcat');
    assert.equal(published.length, 1);
    const [record] = published;
    assert.equal(record.participantId, undefined);
    assert.equal(record.publisher, 'Social Registry Office');
    assert.equal(record.publisherId, 'https://social.example.org/office');
    assert.equal(record.serviceId, 'https://social.example.org/services/openspp');
    assert.equal(record.endpointUrl, 'https://adapter.example.org/govstack/registries');
    assert.equal(record.originContentDigest, digest(dcat));
    const detail = await runWorkflow(browse, 'listOperations', record.recordId);
    assert.equal(detail.openapiDigest, digest(selectedOpenApi));
    assert.equal(detail.contractUrl, contractUrl);
    const { operationId, method, path } = examples.openspp;
    assert.deepEqual(detail.operations, [{ operationId, method, path }]);
  });

test('live mixed DCAT 3 and DSP 2025-1 catalog distinguishes connectors and refuses ordinary API selection',
  { skip: process.env.DISCOVERY_CATALOG_LIVE !== '1' }, async t => {
    const dspCatalog = JSON.stringify({
      '@context': ['https://w3id.org/dspace/2025/1/context.jsonld'],
      '@id': 'https://partner.example.org/dsp/catalog',
      '@type': 'Catalog',
      participantId: 'urn:dsp:partner:demo',
      title: 'Partner DSP Catalog',
      service: [{
        '@id': 'https://partner.example.org/dsp/connector',
        '@type': 'DataService',
        title: 'Partner DSP Connector',
        endpointURL: 'https://partner.example.org/dsp',
      }],
    });
    const dcat = await readFile(new URL('./fixtures/dcat-catalog.jsonld', import.meta.url));
    const directory = await startDiscovery({ dcat, dsp: dspCatalog });
    t.after(directory.close);
    const browse = { mode: 'discovery', baseUrl: directory.url, development: true };
    const records = await runWorkflow(browse, 'listServices');
    const connector = records.find(row => row.serviceKind === 'dsp-connector');
    assert.ok(connector);
    assert.equal(connector.participantId, 'urn:dsp:partner:demo');
    assert.ok(connector.conformsTo.some(profile => profile === dspProfile));
    await assert.rejects(runWorkflow(browse, 'listOperations', connector.recordId));
  });
