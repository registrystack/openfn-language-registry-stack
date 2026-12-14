import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { planRegistration } from '../../packages/registry-discovery/src/connector.js';
import { renderDcat, runRegistry } from './live.mjs';

const source = fileURLToPath(new URL('./fixtures/services.json', import.meta.url));
const manifest = JSON.parse(readFileSync(source, 'utf8'));
const dcat = JSON.parse(readFileSync(new URL('./fixtures/dcat-catalog.jsonld', import.meta.url), 'utf8'));
const statusContractBytes = readFileSync(new URL('./fixtures/status.openapi.json', import.meta.url), 'utf8');
const projectContractBytes = readFileSync(new URL('./fixtures/project/contracts/status.openapi.json', import.meta.url), 'utf8');
const statusContract = JSON.parse(statusContractBytes);
const originsYaml = readFileSync(new URL('./fixtures/project/origins.yaml', import.meta.url), 'utf8');

test('the standalone DCAT 3 catalog describes the three services without participantId and pairs with OpenAPI', () => {
  assert.equal(manifest.kind, 'ManifestMetadata');
  assert.equal(manifest.catalog.participantId, undefined);
  assert.equal(dcat['@type'], 'dcat:Catalog');
  assert.equal(dcat['dspace:participantId'], undefined);
  assert.equal(dcat['dcterms:publisher']['foaf:name'], 'Ministry of Health');
  assert.equal(dcat['dcterms:publisher']['@id'], 'https://health.example.org/ministry');
  assert.equal(dcat['dcat:service'].length, 3);
  for (const service of manifest.dataServices) {
    const entry = dcat['dcat:service'].find(s => s['@id'] === service.iri);
    assert.ok(entry, service.iri);
    assert.equal(entry['@type'], 'dcat:DataService');
    assert.equal(entry['dcterms:title'], service.title);
    assert.equal(entry['dcat:endpointURL']['@id'], service.endpointUrl);
    assert.equal(entry['dcat:endpointDescription']['@id'], service.endpointDescription);
    assert.equal(entry['dcat:servesDataset'].length, 1);
  }
  const regions = dcat['dcat:service'].find(s => s['@id'] === 'https://health.example.org/services/regions');
  assert.equal(regions['dcterms:description'], undefined);
  assert.equal(statusContractBytes, projectContractBytes);
  assert.equal(statusContract.paths['/v1/regions'].get.operationId, 'listRegions');
  assert.equal(statusContract.paths['/v1/status'].get.operationId, undefined);
  assert.match(originsYaml, /profile:\s*dcat-jsonld/);
  assert.match(originsYaml, /contractFile:\s*contracts\/status\.openapi\.json/);
});

test('the public region list needs only a local OpenAPI contract for a registration preview', () => {
  const plan = planRegistration({
    manifest,
    dataServiceId: 'regions',
    subsystem: 'DEV:GOV:123:Health',
    serviceCode: 'regions',
    operationIds: ['listRegions'],
    openapi: statusContract,
  });
  assert.equal(plan.endpoints.length, 1);
  assert.equal(plan.endpoints[0].backendUrl, 'https://regions.example.org/v1/regions');
  assert.deepEqual(plan.endpoints[0].body, { service_code: 'regions', method: 'GET', path: '/v1/regions' });
  assert.doesNotMatch(JSON.stringify(plan), /opencrvs|dhis2|service-clients/);
});

test('Registry Manifest validates the source and renders a standard DCAT 3 JSON-LD catalog', {
  skip: process.env.DISCOVERY_LIVE !== '1',
}, async () => {
  await runRegistry('registry-manifest', ['validate', source, '--deny-warnings']);
  const rendered = JSON.parse(await renderDcat(source));
  assert.equal(rendered['@type'], 'dcat:Catalog');
  assert.equal(rendered['dcat:service'].length, 3);
});
