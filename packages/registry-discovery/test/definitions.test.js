import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { definitionVisibility } from '../src/definitions.cjs';

const binding = {
  audience: 'urn:example:audience:standalone-app',
  issuedBy: 'urn:example:issuer:standalone-evidence',
  providedBy: 'urn:example:provider:standalone-evidence',
};
const selection = {
  handle: 'adult-status', requirement: 'urn:example:requirement:adult-status:v1',
  purpose: 'age-check', evidenceType: 'urn:example:evidence-type:adult-status:v1',
  configurationRevision: 'sha256:' + 'a'.repeat(64),
};
const entry = {
  ...selection, kind: 'criterion', responseFormats: ['signed-jws'],
  referenceFrameworks: ['urn:example:framework:adult-status'],
  subjects: [{
    role: 'subject', cardinality: 'one',
    selector: { profile: 'record-by-id', valueOrigin: 'request', fields: [{ name: 'id', type: 'uuid' }] },
  }],
  concepts: [{
    handle: 'adult', concept: 'urn:example:concept:adult', required: true, form: { type: 'boolean' },
  }],
};
const document = {
  ...binding, schema: 'registry.evidence-definitions/v1', assuranceProfile: 'local',
  maximumHolderBoundBatchSize: 1, definitions: [entry],
};
const visible = { status: 'visible', reason: 'matched' };
const unknown = reason => ({ status: 'unknown', reason });

async function provider(t) {
  const reply = { status: 200, cache: 'no-store', body: document };
  const calls = [];
  const server = createServer((req, res) => {
    calls.push([req.method, req.url, req.headers.authorization === 'Bearer synthetic-caller']);
    res.writeHead(reply.status, {
      'Content-Type': 'application/json', 'Cache-Control': reply.cache,
      ...(reply.status === 302 && { Location: '/redirected' }),
    });
    res.end(JSON.stringify(reply.body) + (reply.padding ?? ''));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const input = {
    baseUrl: 'http://127.0.0.1:' + server.address().port + '/provider',
    development: true, token: 'synthetic-caller', definition: { ...binding, ...selection },
  };
  return { input, calls, reply };
}

test('checks the authenticated provider on every call, returning only visibility', async t => {
  const { input, calls, reply } = await provider(t);
  assert.deepEqual(await definitionVisibility(input), visible);
  reply.body = { ...document, definitions: [] };
  assert.deepEqual(await definitionVisibility(input), unknown('not-listed'));
  assert.deepEqual(calls, Array(2).fill(['GET', '/provider/v1/evidence-definitions', true]));
});

test('requires the whole requester binding and one unambiguous definition handle', async t => {
  const { input, reply } = await provider(t);
  for (const key of Object.keys(binding)) {
    reply.body = { ...document, [key]: 'urn:example:other' };
    assert.deepEqual(await definitionVisibility(input), unknown('mismatch'));
  }
  for (const [key, value] of Object.entries({
    requirement: 'urn:example:other', evidenceType: 'urn:example:other',
    purpose: 'other', configurationRevision: 'sha256:' + 'b'.repeat(64),
  })) {
    reply.body = { ...document, definitions: [{ ...entry, [key]: value }] };
    assert.deepEqual(await definitionVisibility(input), unknown('mismatch'));
  }
  reply.body = { ...document, definitions: [{ ...entry, handle: 'other' }] };
  assert.deepEqual(await definitionVisibility(input), unknown('not-listed'));
  reply.body = { ...document, definitions: [entry, { ...entry, purpose: 'other' }] };
  assert.deepEqual(await definitionVisibility(input), unknown('invalid-response'));
});

test('requires a valid non-cacheable document and bounds the response', async t => {
  const { input, reply } = await provider(t);
  reply.cache = 'private, no-store-extra';
  assert.deepEqual(await definitionVisibility(input), unknown('invalid-response'));
  reply.cache = 'private, no-store';
  assert.deepEqual(await definitionVisibility(input), visible);
  for (const body of [
    { ...document, definitions: [selection] }, { ...document, extra: true },
    { ...document, definitions: [{ ...entry, extra: true }] },
    { ...document, definitions: [entry, { ...entry, handle: 'other', requirement: '/relative' }] },
    { ...document, definitions: [entry, entry] },
  ]) {
    reply.body = body;
    assert.deepEqual(await definitionVisibility(input), unknown('invalid-response'));
  }
  // Valid JSON whose trailing whitespace takes it over the wire limit.
  reply.body = document;
  reply.padding = ' '.repeat(4 * 1024 * 1024);
  assert.deepEqual(await definitionVisibility(input), unknown('invalid-response'));
});

test('refusals, redirects and outages cannot establish visibility', async t => {
  const { input, calls, reply } = await provider(t);
  const cases = [
    [401, 'authentication'], [403, 'authentication'], [404, 'unsupported'],
    [405, 'unsupported'], [503, 'unavailable'], [429, 'unavailable'], [302, 'invalid-response'],
  ];
  for (const [status, reason] of cases) {
    reply.status = status;
    assert.deepEqual(await definitionVisibility(input), unknown(reason));
  }
  assert.equal(calls.length, cases.length);
});

test('rejects invalid configuration before I/O with a fixed error', async t => {
  const { input, calls } = await provider(t);
  const invalid = [
    { development: false }, { baseUrl: 'https://example.org' }, { token: '' },
    { definition: null }, { definition: selection },
    ...[
      { extra: true }, { handle: 'Uppercase' }, { requirement: '/relative' },
      { purpose: 'not valid' }, { configurationRevision: 'unversioned' },
      { evidenceType: 'urn:' + 'x'.repeat(512) }, { providedBy: 17 },
    ].map(fields => ({ definition: { ...input.definition, ...fields } })),
  ];
  for (const options of invalid) {
    await assert.rejects(definitionVisibility({ ...input, ...options }), {
      message: 'Check the Evidence provider and definition settings',
    });
  }
  assert.equal(calls.length, 0);
});
