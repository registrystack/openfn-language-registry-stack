import assert from 'node:assert/strict';
import test from 'node:test';
import { compare } from './demo.mjs';

function check(result) {
  assert.deepEqual(result.services, ['DHIS2 Tracker', 'Health regions', 'OpenCRVS birth registration']);
  assert.deepEqual(result.regions, [{ code: 'N', name: 'North' }, { code: 'S', name: 'South' }]);
  assert.equal(result.sameResult, true);
  assert.equal(result.revokedRouteStopped, true);
  assert.deepEqual(result.providerCalls, ['direct', 'via X-Road fixture']);
}

test('one OpenFn job reads the public service directly and through an X-Road fixture', async () => {
  check(await compare({ fixtures: true }));
});

test('real mixed catalog, Evidence SDK and OpenFn workflow agree with the local routes', {
  skip: !process.env.DISCOVERY_CATALOG_LIVE,
}, async () => {
  const result = await compare();
  check(result);
  assert.deepEqual(result.evidence, ['urn:example:service:evidence']);
  assert.equal(result.dcatServices, 4);
});

test('independent DCAT 3 JSON-LD runs without Registry Manifest', {
  skip: !process.env.DISCOVERY_CATALOG_LIVE,
}, async () => {
  const result = await compare({ independent: true });
  check(result);
  assert.deepEqual(result.evidence, ['urn:example:service:evidence']);
  assert.equal(result.dcatServices, 4);
});
