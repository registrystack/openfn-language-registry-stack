import assert from 'node:assert/strict';
import test from 'node:test';
import { listXRoad } from '../src/xroad.js';

const config = { clientId: 'DEV/GOV/456/OpenFn', subsystem: 'DEV/GOV/123/Registry' };
const provider = {
  xroad_instance: 'DEV', member_class: 'GOV', member_code: '123', subsystem_code: 'Registry',
};
const get = { method: 'GET', path: '/v1/evidence-definitions' };
const post = { ...get, method: 'POST' };
const glob = { method: 'GET', path: '/v1/*' };
const any = { method: '*', path: '**' };

function fixture() {
  const service = {
    ...provider, object_type: 'SERVICE', service_code: 'evidence', service_type: 'REST',
    endpoint_list: [get, post, glob, any],
  };
  const responses = {
    listClients: { member: [
      { id: { object_type: 'MEMBER', xroad_instance: 'DEV', member_class: 'GOV', member_code: '123' } },
      { id: { ...provider, object_type: 'SUBSYSTEM' } },
    ] },
    listMethods: { service: [
      service, { ...service, service_code: 'other', service_type: 'OPENAPI', endpoint_list: [get] },
    ] },
    allowedMethods: { service: [{ ...service, endpoint_list: [get, glob, any] }] },
  };
  const calls = [];
  async function read(path, options) {
    calls.push({ path, options });
    return responses[path.split('/').at(-1)];
  }
  return { responses, calls, read };
}

test('compare exact endpoints within a service, retaining listed but unavailable routes', async () => {
  const { read, calls } = fixture();
  assert.deepEqual(await listXRoad(config, read), [
    { serviceCode: 'evidence', serviceType: 'REST', endpoints: [
      { ...get, allowed: true }, { ...post, allowed: false },
      { ...glob, allowed: false }, { ...any, allowed: false },
    ] },
    { serviceCode: 'other', serviceType: 'OPENAPI', endpoints: [{ ...get, allowed: false }] },
  ]);
  assert.deepEqual(calls, ['/listClients', '/r1/DEV/GOV/123/Registry/listMethods',
    '/r1/DEV/GOV/123/Registry/allowedMethods'].map(path =>
    ({ path, options: { headers: { 'X-Road-Client': config.clientId } } })));
});

test('an unrelated RPC-style REST path stays visible without blocking another service', async () => {
  const { read, responses } = fixture();
  const search = { method: 'POST', path: "/v1/group@district+local/regions:search" };
  responses.listMethods.service[1].endpoint_list = [search];
  const [selected, other] = await listXRoad(config, read);
  assert.equal(selected.endpoints[0].allowed, true);
  assert.deepEqual(other.endpoints, [{ ...search, allowed: false }]);
});

test('a wildcard, absent grant, or empty endpoint list never implies permission', async () => {
  const { responses, read } = fixture();
  for (const endpoints of [[glob, any], [], null]) {
    if (endpoints) responses.allowedMethods.service[0].endpoint_list = endpoints;
    else responses.allowedMethods.service = [];
    const services = await listXRoad(config, read);
    assert.ok(services.every(service => service.endpoints.every(endpoint => !endpoint.allowed)));
  }
  responses.listMethods.service = [];
  assert.deepEqual(await listXRoad(config, read), []);
});

test('reject invalid subsystem identifiers before reading metadata', async () => {
  const { read, calls } = fixture();
  await assert.rejects(listXRoad({ ...config, subsystem: 'OTHER/GOV/123/Registry' }, read), /instance/);
  for (const value of ['', 'DEV/GOV/123', 'DEV/GOV/123/..', 'DEV/GOV/123/a/b',
    'DEV/GOV/123/%2F', 'DEV/GOV/123/\n', 'https://other.example/path', null]) {
    for (const key of ['clientId', 'subsystem']) {
      await assert.rejects(listXRoad({ ...config, [key]: value }, read), new RegExp(key));
    }
  }
  assert.equal(calls.length, 0);
});

test('encode raw identifier components separately in the client header and service path', async () => {
  const { read, calls, responses } = fixture();
  responses.listClients.member[1].id.subsystem_code = 'Registry+1';
  for (const reply of [responses.listMethods, responses.allowedMethods]) {
    for (const service of reply.service) service.subsystem_code = 'Registry+1';
  }
  await listXRoad({ clientId: 'DEV/GOV/456/OpenFn=1', subsystem: 'DEV/GOV/123/Registry+1' }, read);
  assert.equal(calls[1].path, '/r1/DEV/GOV/123/Registry%2B1/listMethods');
  assert.equal(calls[1].options.headers['X-Road-Client'], 'DEV/GOV/456/OpenFn%3D1');
});

test('require one matching provider before reading its methods', async () => {
  for (const count of [0, 2]) {
    const { read, responses, calls } = fixture();
    responses.listClients.member = Array(count).fill(responses.listClients.member[1]);
    await assert.rejects(listXRoad(config, read), /listClients/);
    assert.equal(calls.length, 1);
  }
});

for (const name of ['listMethods', 'allowedMethods']) {
  test(name + ' rejects missing, malformed, foreign and duplicate entries', async () => {
    for (const change of [
      reply => delete reply.service,
      reply => reply.service.push(reply.service[0]),
      (_, service) => delete service.endpoint_list,
      (_, service) => service.endpoint_list.push(get),
      (_, service) => { service.subsystem_code = 'Other'; },
      (_, service) => { service.service_version = 'v1'; },
      (_, service) => { service.service_type = 'SOAP'; },
      (_, service) => { service.service_code = '../other'; },
      (_, service) => { service.object_type = 'MEMBER'; },
      (_, service) => { service.endpoint_list = [{ method: 'get', path: '/' }]; },
      ...['//host', 'https://host', '/..', '/a/%2e', '/a?x', '/a#b', '/a\\b', null].map(path =>
        (_, service) => { service.endpoint_list = [{ method: 'GET', path }]; }),
    ]) {
      const { read, responses } = fixture();
      change(responses[name], responses[name].service[0]);
      await assert.rejects(listXRoad(config, read), new RegExp(name), String(change));
    }
  });
}

test('reject permissions inconsistent with the listing instead of merging snapshots', async () => {
  for (const change of [{ service_type: 'OPENAPI' }, { service_code: 'unknown' },
    { endpoint_list: [{ ...get, path: '/other' }] }]) {
    const { read, responses } = fixture();
    Object.assign(responses.allowedMethods.service[0], change);
    await assert.rejects(listXRoad(config, read), /allowedMethods/);
  }
});
