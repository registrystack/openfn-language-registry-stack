import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { runWorkflow } from './workflow.mjs';

test('one OpenFn job reads regions through either directory and rechecks permission', async t => {
  const regions = [{ code: 'N', label: 'North' }];
  const clientId = 'DEV/GOV/456/OpenFn';
  const subsystem = 'DEV/GOV/123/Health';
  const prefix = '/r1/' + subsystem;
  const id = { xroad_instance: 'DEV', member_class: 'GOV', member_code: '123', subsystem_code: 'Health' };
  const endpoint = { method: 'GET', path: '/v1/regions' };
  const service = { ...id, object_type: 'SERVICE', service_type: 'REST', service_code: 'regions', endpoint_list: [endpoint] };
  const digest = 'sha256:' + '1'.repeat(64);
  const requests = [];
  let revoked = false;

  const server = createServer((req, res) => {
    requests.push([req.method, req.url, req.headers['x-road-client']]);
    const reply = value => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(value));
    switch (req.url.split('?')[0]) {
      case '/v1/catalog': return reply({ catalogRevision: digest, items: [record] });
      case '/listClients': return reply({ member: [{ id: { ...id, object_type: 'SUBSYSTEM' } }] });
      case prefix + '/listMethods': return reply({ service: [service] });
      case prefix + '/allowedMethods': return reply({ service: revoked ? [] : [service] });
      case '/v1/regions':
      case prefix + '/regions/v1/regions': return reply(regions);
      default: return res.writeHead(404).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const baseUrl = 'http://127.0.0.1:' + server.address().port;
  const pin = {
    originId: 'ministry', serviceId: 'https://health.example.org/services/regions',
    publisher: 'Health', publisherId: 'https://health.example.org/ministry',
    originUrl: 'https://health.example.org/dcat.jsonld',
    originContentDigest: digest, endpointUrl: baseUrl,
  };
  const record = { ...pin, recordId: 'urn:example:regions', title: 'Regions', serviceKind: 'data-service', conformsTo: [] };
  const discovery = { mode: 'discovery', development: true, baseUrl, service: { ...pin, path: endpoint.path } };
  const xroad = { mode: 'xroad', development: true, baseUrl, clientId, subsystem,
    service: { serviceCode: 'regions', path: endpoint.path } };

  assert.deepEqual(await runWorkflow(discovery, 'listServices'), [record]);
  assert.deepEqual(await runWorkflow(xroad, 'listServices'), [
    { serviceCode: 'regions', serviceType: 'REST', endpoints: [{ ...endpoint, allowed: true }] },
  ]);
  assert.deepEqual(await runWorkflow(discovery), regions);
  assert.deepEqual(await runWorkflow(xroad), regions);
  revoked = true;
  await assert.rejects(runWorkflow(xroad), /getPublicService failed/);
  const listing = ['/listClients', prefix + '/listMethods', prefix + '/allowedMethods'].map(path => ['GET', path, clientId]);
  assert.deepEqual(requests, [
    ['GET', '/v1/catalog', undefined], ...listing,
    ['GET', '/v1/catalog?serviceId=' + encodeURIComponent(pin.serviceId) + '&serviceKind=data-service', undefined],
    ['GET', '/v1/regions', undefined], ...listing,
    ['GET', prefix + '/regions/v1/regions', clientId], ...listing,
  ]);
});

test('a record selected in an OpenFn job fetches the operations for that record only, including unnamed operations', async t => {
  const revision = 'sha256:' + '2'.repeat(64);
  const openapiDigest = 'sha256:' + '3'.repeat(64);
  const contractUrl = 'https://example.org/openapi.json';
  const record = {
    recordId: 'urn:example:record:regions', serviceId: 'urn:example:regions', serviceKind: 'data-service',
    originId: 'example', title: 'Regions', endpointUrl: 'https://example.org',
    endpointDescription: contractUrl, conformsTo: [],
    originUrl: 'https://example.org/dcat.jsonld', originContentDigest: revision,
  };
  const unnamed = { method: 'GET', path: '/v1/status', summary: 'Public status' };
  const calls = [];
  const server = createServer((req, res) => {
    calls.push(req.url);
    const { recordId, serviceId, originContentDigest } = record;
    const body = req.url.startsWith('/v1/catalog?') ? { items: [record] }
      : { items: [unnamed], recordId, serviceId, originContentDigest, contractUrl, openapiDigest };
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ catalogRevision: revision, ...body }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const config = { mode: 'discovery', baseUrl: 'http://127.0.0.1:' + server.address().port, development: true };
  const result = await runWorkflow(config, 'listOperations', record.recordId);
  assert.deepEqual(result.operations, [unnamed]);
  assert.equal(result.contractUrl, contractUrl);
  assert.equal(result.openapiDigest, openapiDigest);
  assert.equal(result.record.recordId, record.recordId);
  assert.deepEqual(calls, ['catalog', 'operations'].map(name => '/v1/' + name + '?recordId=' + encodeURIComponent(record.recordId)));
});

test('the pilot accepts only fixed jobs and loopback destinations', async () => {
  const baseUrl = 'http://127.0.0.1:8080';
  await assert.rejects(runWorkflow({ baseUrl }, 'anything'), /operation/);
  await assert.rejects(runWorkflow({ baseUrl: 'https://example.org' }, 'listServices'), /loopback/);
  await assert.rejects(runWorkflow({ mode: 'discovery', baseUrl, service: { endpointUrl: 'https://example.org' } }), /loopback/);
  await assert.rejects(runWorkflow({ mode: 'consultation', baseUrl,
    service: { endpointUrl: 'https://other.example.org/govstack/registries' } }, 'checkAccess'), /loopback/);
});
