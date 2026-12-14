import assert from 'node:assert/strict';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { metadata, getPublicService } from '../../packages/registry-discovery/src/index.js';
import { startLab } from './lab.mjs';
import { runWorkflow } from './workflow.mjs';

export async function compare(options = {}) {
  const lab = await startLab(options);
  try {
    const records = await runWorkflow(lab.discovery, 'listServices');
    const services = records.filter(s => s.serviceKind === 'data-service');
    const regionsRecord = services.find(s => s.serviceId === lab.discovery.service.serviceId);
    assert.ok(regionsRecord && regionsRecord.participantId === undefined);
    const regionsOps = await runWorkflow(lab.discovery, 'listOperations', regionsRecord.recordId);
    assert.ok(regionsOps.operations.some(op => op.operationId === 'listRegions' && op.method === 'GET' && op.path === '/v1/regions'));
    assert.ok(regionsOps.operations.some(op => op.operationId === undefined && op.method === 'GET' && op.path === '/v1/status'));
    const editor = await metadata(lab.discovery);
    for (const row of services) {
      assert.ok(editor.children.some(node => node.name === row.recordId && node.label.includes(row.title)));
    }
    assert.deepEqual(lab.calls, []);
    const regions = await runWorkflow(lab.discovery);
    const routed = await runWorkflow(lab.xroad);
    assert.deepEqual(routed, regions);
    lab.revoke();
    await assert.rejects(getPublicService()({ configuration: lab.xroad }), /allowedMethods/);
    assert.deepEqual(lab.calls, ['direct', 'via X-Road fixture']);

    const result = {
      directory: options.fixtures ? 'Discovery fixture' : 'Registry Discovery',
      services: services.map(s => s.title).sort(), regions, providerCalls: lab.calls,
      sameResult: true, revokedRouteStopped: true,
    };
    if (!options.fixtures) {
      const evidence = await runWorkflow(lab.evidence, 'listServices');
      result.evidence = evidence.map(row => row.serviceId);
      const response = await fetch(lab.discovery.baseUrl + '/v1/catalog.jsonld',
        { redirect: 'error', signal: AbortSignal.timeout(5000) });
      assert.equal(response.status, 200);
      const catalog = await response.json();
      assert.equal(JSON.stringify(catalog).includes('odrl:'), false);
      const graphNodes = catalog['@graph'];
      assert.ok(Array.isArray(graphNodes));
      const rootCatalog = graphNodes.find(node => node['@type'] === 'dcat:Catalog');
      assert.ok(rootCatalog);
      const descriptions = rootCatalog['dcat:record'];
      assert.equal(descriptions.length, records.length);
      const namedGraphs = new Map(
        graphNodes
          .filter(node => Array.isArray(node['@graph']) && typeof node['@id'] === 'string')
          .map(node => [node['@id'], node['@graph']]),
      );
      const exportedServiceIds = [];
      for (const row of records) {
        const entry = descriptions.find(d => d['dct:identifier'] === row.recordId);
        assert.ok(entry);
        const source = entry['dct:source'];
        assert.equal(source['@id'], row.originUrl);
        assert.equal(source['spdx:checksum']['spdx:checksumValue']['@value'], row.originContentDigest.slice(7));
        const claimNodes = namedGraphs.get(entry['@id']) ?? [];
        const topic = claimNodes.find(s => s['@id'] === entry['foaf:primaryTopic']['@id']);
        assert.ok(topic);
        exportedServiceIds.push(topic['@id']);
        assert.equal(topic['@id'], row.serviceId);
        assert.equal(topic['dcat:endpointURL']?.['@id'], row.endpointUrl);
      }
      assert.deepEqual(exportedServiceIds.sort(), records.map(s => s.serviceId).sort());
      result.dcatServices = exportedServiceIds.length;
    }
    return result;
  } finally {
    await lab.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({ options: { live: { type: 'boolean' }, independent: { type: 'boolean' } } });
  console.log(JSON.stringify(await compare({ fixtures: !values.live, independent: Boolean(values.independent) }), null, 2));
}
