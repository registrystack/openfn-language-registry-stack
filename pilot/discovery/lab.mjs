import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import source from './fixtures/services.json' with { type: 'json' };
import rendered from './fixtures/services.catalog.json' with { type: 'json' };
import { runRegistry, startDiscovery } from './live.mjs';

const path = '/v1/regions';
const clientId = 'DEV/GOV/456/OpenFn';
const subsystem = 'DEV/GOV/123/Health';
const prefix = '/r1/' + subsystem;

async function listen(handler, resources) {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  resources.push(promisify(server.close.bind(server)));
  return 'http://127.0.0.1:' + server.address().port;
}

function reply(response, body, status = 200) {
  response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
}

async function publication(endpoint, fixtures) {
  if (fixtures) {
    const catalog = structuredClone(rendered);
    catalog.data_services.find(s => s.id === 'regions').endpoint_url = endpoint;
    return JSON.stringify(catalog);
  }
  const manifest = structuredClone(source);
  manifest.dataServices.find(s => s.id === 'regions').endpointUrl = endpoint;
  const scratch = await mkdtemp(join(process.env.DISCOVERY_SCRATCH || tmpdir(), 'manifest-'));
  try {
    const file = join(scratch, 'services.json');
    await writeFile(file, JSON.stringify(manifest));
    return await runRegistry('registry-manifest', ['render', file, '--artifact-format', 'catalog']);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

async function fixtureDirectory(bytes, digest, resources) {
  const manifestUrl = 'https://health.example.org/catalog.json';
  const catalog = JSON.parse(bytes);
  const items = catalog.data_services.map(s => ({
    serviceKind: 'data-service', serviceId: s.iri, recordId: 'urn:example:record:' + s.id,
    publisher: catalog.publisher, participantId: catalog.participant_id, title: s.title,
    endpointUrl: s.endpoint_url, endpointDescription: s.endpoint_description, conformsTo: [],
    originId: 'example-manifest', originUrl: manifestUrl, originContentDigest: digest,
  }));
  const url = await listen((req, res) => {
    const request = new URL(req.url, 'http://127.0.0.1');
    if (request.pathname !== '/v1/catalog' || req.method !== 'GET') return reply(res, {}, 404);
    const id = request.searchParams.get('serviceId');
    reply(res, { catalogRevision: digest, items: items.filter(row => !id || row.serviceId === id) });
  }, resources);
  return { url, manifestUrl };
}

export async function startLab({ fixtures = false } = {}) {
  const resources = [];
  const calls = [];
  const close = () => Promise.all(resources.map(stop => stop()));
  let allowed = true;
  try {
    const endpointUrl = await listen((req, res) => {
      if (req.url !== path || req.method !== 'GET') return reply(res, {}, 404);
      calls.push(req.headers['x-demo-via'] ? 'via X-Road fixture' : 'direct');
      reply(res, [{ code: 'N', name: 'North' }, { code: 'S', name: 'South' }]);
    }, resources);
    const manifest = await publication(endpointUrl, fixtures);
    const originContentDigest = 'sha256:' + createHash('sha256').update(manifest).digest('hex');
    const directory = fixtures ? await fixtureDirectory(manifest, originContentDigest, resources)
      : await startDiscovery({ manifest });
    if (directory.close) resources.push(directory.close);

    const id = { xroad_instance: 'DEV', member_class: 'GOV', member_code: '123', subsystem_code: 'Health' };
    const entry = { ...id, object_type: 'SERVICE', service_type: 'REST', service_code: 'regions',
      endpoint_list: [{ method: 'GET', path }] };
    const xroadUrl = await listen(async (req, res) => {
      if (req.method !== 'GET' || req.headers['x-road-client'] !== clientId) return reply(res, {}, 403);
      if (req.url === '/listClients') return reply(res, { member: [{ id: { ...id, object_type: 'SUBSYSTEM' } }] });
      if (req.url === prefix + '/listMethods') return reply(res, { service: [entry] });
      if (req.url === prefix + '/allowedMethods') return reply(res, { service: allowed ? [entry] : [] });
      if (req.url !== prefix + '/regions' + path) return reply(res, {}, 404);
      if (!allowed) return reply(res, {}, 403);
      try {
        const result = await fetch(endpointUrl + path, {
          headers: { 'x-demo-via': 'fixture' }, redirect: 'error', signal: AbortSignal.timeout(5000),
        });
        reply(res, await result.json(), result.status);
      } catch {
        reply(res, { error: 'Local provider unavailable' }, 502);
      }
    }, resources);

    // Approval is derived from the locally reviewed publication, independently
    // of the values returned by the directory.
    const service = {
      serviceId: 'https://health.example.org/services/regions', participantId: 'https://health.example.org/ministry',
      originId: 'example-manifest', originUrl: directory.manifestUrl, originContentDigest, endpointUrl, path,
    };
    return {
      discovery: { mode: 'discovery', baseUrl: directory.url, development: true, service },
      xroad: { mode: 'xroad', baseUrl: xroadUrl, development: true, clientId, subsystem,
        service: { serviceCode: 'regions', path } },
      evidence: { mode: 'evidence', baseUrl: directory.url, development: true,
        requirementId: 'urn:example:requirement:adult-status',
        jurisdiction: 'https://publications.europa.eu/resource/authority/territory/DEU' },
      calls, revoke: () => { allowed = false; }, close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
