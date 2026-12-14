import assert from 'node:assert/strict';
import { runRegistry } from './live.mjs';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { planRegistration } from '../../packages/registry-discovery/src/connector.js';

const source = fileURLToPath(new URL('./fixtures/services.json', import.meta.url));
const manifest = JSON.parse(readFileSync(source, 'utf8'));
const rendered = readFileSync(new URL('./fixtures/services.catalog.json', import.meta.url), 'utf8');
const catalog = JSON.parse(rendered);

test('the ministry catalog preserves the three service descriptions and their datasets', () => {
  assert.equal(manifest.kind, 'ManifestMetadata');
  assert.equal(catalog.schema_version, 'registry-manifest-catalog/v1');
  assert.equal(catalog.participant_id, 'https://health.example.org/ministry');
  assert.equal(catalog.participant_id, manifest.catalog.participantId);
  assert.equal(catalog.publisher, 'Ministry of Health');
  assert.equal(catalog.publisher, manifest.catalog.publisher.name);
  assert.deepEqual(catalog.data_services.map(s => s.id).sort(), ['dhis2', 'opencrvs', 'regions']);
  assert.equal(manifest.dataServices.length, catalog.data_services.length);
  for (const service of manifest.dataServices) {
    const { id, iri, title, description, endpointUrl, endpointDescription, servesDatasets } = service;
    assert.equal(iri, `https://health.example.org/services/${id}`);
    const origin = `https://${id}.example.org`;
    assert.equal(endpointUrl, id === 'regions' ? origin : origin + '/govstack/registries');
    assert.equal(endpointDescription, origin + '/openapi.json');
    assert.equal(servesDatasets.length, 1);
    assert.ok(manifest.datasets.some(dataset => dataset.id === servesDatasets[0]));
    assert.deepEqual(catalog.data_services.find(s => s.id === id), {
      id, iri, title, description, endpoint_url: endpointUrl,
      endpoint_description: endpointDescription, serves_datasets: servesDatasets,
    });
  }
});

test('the public region list needs only a local OpenAPI contract for a registration preview', () => {
  const options = {
    manifest,
    dataServiceId: 'regions',
    subsystem: 'DEV:GOV:123:Health',
    serviceCode: 'regions',
    operationIds: ['listRegions'],
    openapi: {
      openapi: '3.1.0',
      info: { title: 'Health regions', version: '1.0.0' },
      paths: {
        '/v1/regions': {
          get: { operationId: 'listRegions', responses: { '200': { description: 'Region codes and names' } } },
        },
      },
    },
  };
  const plan = planRegistration({ ...options, manifest: catalog });
  assert.deepEqual(plan, planRegistration(options));
  assert.equal(plan.endpoints.length, 1);
  assert.equal(plan.endpoints[0].backendUrl, 'https://regions.example.org/v1/regions');
  assert.deepEqual(plan.endpoints[0].body, { service_code: 'regions', method: 'GET', path: '/v1/regions' });
  assert.doesNotMatch(JSON.stringify(plan), /opencrvs|dhis2|service-clients/);
});

test('Registry Manifest validates the source and reproduces the public catalog byte for byte', {
  skip: process.env.DISCOVERY_LIVE !== '1',
}, async () => {
  await runRegistry('registry-manifest', ['validate', source, '--deny-warnings']);
  const output = await runRegistry('registry-manifest', ['render', source, '--artifact-format', 'catalog']);
  assert.equal(output, rendered);
});
