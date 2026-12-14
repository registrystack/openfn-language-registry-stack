import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { listEvidence } from '../src/evidence.cjs';

const jurisdiction = 'https://publications.europa.eu/resource/authority/territory/DEU';
const question = { requirementId: 'urn:example:requirement:adult-status', jurisdiction };
const adult = 'urn:example:evidence-type:adult-status';
const residence = 'urn:example:evidence-type:residence';
const digest = 'sha256:' + 'a'.repeat(64);
const alternative = {
  evidenceTypeListId: 'urn:example:list:a', evidenceTypeIds: [adult],
  mappingId: 'urn:example:mapping', mappingAuthorityId: 'urn:example:authority',
};

function record(id, types = [adult]) {
  // Sorted keys for the canonical capability identity of these synthetic records.
  const binding = {
    conformsTo: ['https://registrystack.org/evidence/profile/v1'],
    endpointUrl: 'https://evidence.example.org', evidenceTypeIds: types,
    operationFamilyIds: [], semanticClassIds: [],
    serviceId: 'urn:example:service:evidence', serviceKind: 'evidence',
  };
  const hash = createHash('sha256').update(JSON.stringify(binding)).digest('hex');
  return {
    ...binding, bindingId: 'urn:registrystack:discovery:binding:sha256:' + hash,
    title: 'Evidence', description: 'Example service', jurisdictions: [jurisdiction],
    recordId: 'record-' + id, originId: id, originUrl: 'https://example.org/' + id,
    originContentDigest: digest, originFetchedAt: '2026-08-14T00:00:00Z',
  };
}

async function directory(t) {
  const calls = [];
  const mapping = { ...question, mappingRevision: digest, alternatives: [alternative] };
  const search = { catalogRevision: digest, items: [record('a')] };
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const url = new URL(req.url, 'http://localhost');
    calls.push({ path: url.pathname, params: url.searchParams, body, authenticated: !!req.headers.authorization });
    res.writeHead(200, { 'content-type': 'application/json', 'Registry-Posture': 'development' });
    res.end(JSON.stringify(url.pathname === '/v1/services' ? search : mapping));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const config = { baseUrl: 'http://127.0.0.1:' + server.address().port, development: true };
  return { config, calls, mapping, search };
}

test('browse public records across VM contexts, keeping independent origins', async t => {
  const { config, calls, search } = await directory(t);
  search.items.push(record('b'));
  const input = runInNewContext('({ ...config })', { config });
  assert.deepEqual(await listEvidence(input), search.items);
  assert.deepEqual(calls.map(c => c.path), ['/v1/services']);
  assert.deepEqual([...calls[0].params], [['serviceKind', 'evidence']]);
  assert.equal(calls[0].authenticated, false);
});

test('one binding must cover the complete required set, even when other origins overlap', async t => {
  const { config, calls, mapping, search } = await directory(t);
  mapping.alternatives = [{ ...alternative, evidenceTypeIds: [adult, residence] }];
  search.items.push(record('b', [residence]), record('c', ['urn:additional', adult, residence]));
  assert.deepEqual(await listEvidence({ ...config, ...question }), [search.items[2]]);
  assert.deepEqual(calls.map(c => c.path), ['/v1/evidence-types/resolve', '/v1/services']);
  assert.deepEqual(JSON.parse(calls[0].body), question);
  assert.deepEqual(calls[1].params.getAll('evidenceType'), [adult, residence]);
  assert.equal(calls[1].params.get('jurisdiction'), jurisdiction);
  assert.ok(calls.every(call => !call.authenticated));
  search.items.pop();
  assert.deepEqual(await listEvidence({ ...config, ...question }), []);
});

test('empty mapping has no results, ambiguity or wrong question stops before search', async t => {
  const { config, calls, mapping } = await directory(t);
  const input = { ...config, ...question };
  mapping.alternatives = [];
  assert.deepEqual(await listEvidence(input), []);
  mapping.alternatives = [alternative, { ...alternative, evidenceTypeListId: 'urn:example:list:b' }];
  await assert.rejects(listEvidence(input), /alternative/i);
  mapping.alternatives = [alternative];
  mapping.requirementId = 'urn:example:wrong-question';
  await assert.rejects(listEvidence(input), /Discovery/);
  assert.ok(calls.every(c => c.path === '/v1/evidence-types/resolve'));
});

test('reject mismatched bindings, jurisdiction, duplicate IDs and conflicting origin provenance', async t => {
  const { config, search } = await directory(t);
  for (const items of [
    [{ ...record('a'), endpointUrl: 'https://wrong.example.org' }],
    [{ ...record('a'), jurisdictions: ['urn:example:other'] }],
    [record('a'), { ...record('b'), recordId: 'record-a' }],
    [record('a'), { ...record('b'), originId: 'a' }],
    [record('a'), { ...record('b'), originUrl: 'https://example.org/a' }],
    [record('a'), { ...record('a', [adult, residence]), recordId: 'record-b', originFetchedAt: '2026-08-15T00:00:00Z' }],
  ]) {
    search.items = items;
    await assert.rejects(listEvidence({ ...config, ...question }), /Discovery/);
  }
});

test('development requires explicit opt-in on loopback and errors omit remote input', async t => {
  const { config } = await directory(t);
  for (const input of [
    { baseUrl: config.baseUrl }, { ...config, development: 'true' },
    { ...config, baseUrl: 'https://wrong.example.org' },
    { ...config, baseUrl: 'http://example@127.0.0.1:1234' },
  ]) {
    await assert.rejects(listEvidence(input), error => {
      assert.match(error.message, /Discovery/);
      assert.doesNotMatch(error.message, /example|127\.0\.0\.1/);
      return true;
    });
  }
});

test('native client reads the live tutorial mapping and service', {
  skip: process.env.DISCOVERY_LIVE !== '1',
}, async t => {
  const { startDiscovery } = await import('../../../pilot/discovery/live.mjs');
  const { url, originUrl, close } = await startDiscovery();
  t.after(close);
  const config = { baseUrl: url, development: true };
  const records = await listEvidence({ ...config, ...question });
  assert.deepEqual(records, await listEvidence(config));
  assert.equal(records.length, 1);
  assert.equal(records[0].originUrl, originUrl);
  assert.deepEqual(records[0].evidenceTypeIds, [adult]);
});
