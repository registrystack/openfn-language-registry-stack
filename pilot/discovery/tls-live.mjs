// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:https';
import { isAbsolute, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { runWorkflow } from './workflow.mjs';

const originContentDigest = 'sha256:' + '1'.repeat(64);
const openapiDigest = 'sha256:' + '2'.repeat(64);
const contractUrl = 'https://civil.example.org/v1/openapi.json';
const service = {
  originId: 'civil', originUrl: 'https://civil.example.org/dcat.jsonld', originContentDigest,
  publisher: 'Civil', recordId: 'urn:example:record:birth', serviceId: 'urn:example:birth',
};
const collection = { collectionId: 'births', registry: 'urn:example:registry:civil' };
const route = { operationId: 'listBirths', method: 'GET', path: '/v1/collections/births/records' };
const capability = {
  capability: 'list', view: 'birth-summary', contract: 'https://civil.example.org/v1/openapi.json',
};
const operation = { ...collection, ...route, ...capability, openapiDigest };

function connection(baseUrl, endpointUrl) {
  return { mode: 'consultation', baseUrl, service: { ...service, endpointUrl }, operation, token: 'synthetic-reader' };
}

async function listen(t, tls, handler) {
  const server = createServer(tls, (req, res) => {
    assert.ok(req.method === 'GET');
    const body = handler(req);
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(body));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return 'https://127.0.0.1:' + server.address().port;
}

async function smoke(t) {
  assert.ok(isAbsolute(process.env.DISCOVERY_SCRATCH ?? ''), 'Set DISCOVERY_SCRATCH to an absolute path');
  const dir = await mkdtemp(join(process.env.DISCOVERY_SCRATCH, 'discovery-tls-'));
  t.after(() => rm(dir, { recursive: true }));
  const key = join(dir, 'key.pem');
  const cert = join(dir, 'cert.pem');
  await promisify(execFile)('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=loopback',
    '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', key, '-out', cert,
  ]);
  const tls = { key: await readFile(key), cert: await readFile(cert) };
  const calls = [];
  const endpointUrl = await listen(t, tls, req => {
    assert.ok(req.url === '/govstack/registries/v1/capabilities');
    const reader = req.headers.authorization === 'Bearer synthetic-reader';
    assert.ok(reader || req.headers.authorization === 'Bearer synthetic-other');
    calls.push(reader ? 'reader' : 'other');
    const entry = { ...capability, family: 'consultation', operationId: route.operationId };
    return { collections: reader ? [{ ...collection, operations: [entry] }] : [] };
  }) + '/govstack/registries';
  const baseUrl = await listen(t, tls, req => {
    assert.ok(!('authorization' in req.headers) && !('cookie' in req.headers));
    const { pathname } = new URL(req.url, 'https://127.0.0.1');
    calls.push(pathname);
    const catalogRevision = originContentDigest;
    if (pathname === '/v1/catalog') {
      const record = {
        ...service, endpointUrl, endpointDescription: contractUrl,
        serviceKind: 'data-service', title: 'Births', conformsTo: [],
      };
      return { catalogRevision, items: [record] };
    }
    assert.ok(pathname === '/v1/operations');
    return { catalogRevision, recordId: service.recordId, serviceId: service.serviceId,
      originContentDigest, contractUrl, openapiDigest, items: [route] };
  });

  // The parent must reject the self-signed directory before any HTTP traffic.
  assert.deepEqual(await runWorkflow(connection(baseUrl, endpointUrl), 'checkAccess'),
    { status: 'unknown', reason: 'directory' });
  assert.deepEqual(calls, []);

  // Node reads extra trust roots at process start. Only this child trusts the fixture.
  await promisify(execFile)(process.execPath, [fileURLToPath(import.meta.url), '--trusted', baseUrl, endpointUrl], {
    env: { ...process.env, NODE_EXTRA_CA_CERTS: cert }, timeout: 30000,
  });
  const reads = ['/v1/catalog', '/v1/operations'];
  assert.deepEqual(calls, [...reads, 'reader', ...reads, 'other', ...reads]);
}

if (process.argv[2] === '--trusted') {
  const config = connection(process.argv[3], process.argv[4]);
  const check = overrides => runWorkflow({ ...config, ...overrides }, 'checkAccess');
  assert.deepEqual(await check({}), { status: 'visible', reason: 'matched' });
  assert.deepEqual(await check({ token: 'synthetic-other' }), { status: 'unknown', reason: 'not-listed' });
  assert.deepEqual(await check({ operation: { ...operation, openapiDigest: originContentDigest } }),
    { status: 'unknown', reason: 'stale' });
} else {
  test('HTTPS checks isolate credentials, reject untrusted TLS and stop on a stale pin', smoke);
}
