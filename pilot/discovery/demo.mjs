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
      const entries = catalog['dcat:service'];
      assert.deepEqual(entries.map(s => s['dct:identifier']).sort(), records.map(s => s.serviceId).sort());
      const descriptions = catalog['dcat:record'];
      assert.equal(descriptions.length, records.length);
      for (const row of records) {
        const entry = descriptions.find(d => d['dct:identifier'] === row.recordId);
        const source = entry['dct:source'];
        assert.equal(source['@id'], row.originUrl);
        assert.equal(source['spdx:checksum']['spdx:checksumValue']['@value'], row.originContentDigest.slice(7));
        const topic = entries.find(s => s['@id'] === entry['foaf:primaryTopic']['@id']);
        assert.equal(topic['dct:identifier'], row.serviceId);
        assert.equal(topic['dcat:endpointURL']?.['@id'], row.endpointUrl);
      }
      result.dcatServices = entries.length;
    }
    return result;
  } finally {
    await lab.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({ options: { live: { type: 'boolean' } } });
  console.log(JSON.stringify(await compare({ fixtures: !values.live }), null, 2));
}
