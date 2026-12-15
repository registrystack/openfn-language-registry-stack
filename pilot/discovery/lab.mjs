import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import source from './fixtures/services.json' with { type: 'json' };
import { renderDcat, startDiscovery } from './live.mjs';

const path = '/v1/regions';
const clientId = 'DEV/GOV/456/OpenFn';
const subsystem = 'DEV/GOV/123/Health';
const prefix = '/r1/' + subsystem;
const regionsContractUrl = 'https://regions.example.org/openapi.json';
const sha256 = bytes => 'sha256:' + createHash('sha256').update(bytes).digest('hex');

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

function iriOf(value) {
  return typeof value === 'string' ? value : value?.['@id'];
}

function openApiOperations(document) {
  const methods = ['get', 'head', 'post', 'put', 'patch', 'delete', 'options', 'trace'];
  const items = [];
  for (const [routePath, pathItem] of Object.entries(document.paths ?? {})) {
    for (const method of methods) {
      const op = pathItem?.[method];
      if (!op) continue;
      items.push({
        ...(op.operationId !== undefined && { operationId: op.operationId }),
        method: method.toUpperCase(),
        path: routePath,
        ...(op.summary !== undefined && { summary: op.summary }),
      });
    }
  }
  return items;
}

async function publication(endpoint, { fixtures, independent }) {
  if (fixtures || independent) {
    const dcat = JSON.parse(await readFile(new URL('./fixtures/dcat-catalog.jsonld', import.meta.url), 'utf8'));
    const regions = dcat['dcat:service'].find(s => s['@id'] === 'https://health.example.org/services/regions');
    regions['dcat:endpointURL'] = { '@id': endpoint };
    return JSON.stringify(dcat, null, 2) + '\n';
  }
  const manifest = structuredClone(source);
  manifest.dataServices.find(s => s.id === 'regions').endpointUrl = endpoint;
  const scratch = await mkdtemp(join(process.env.DISCOVERY_SCRATCH || tmpdir(), 'manifest-'));
  try {
    const file = join(scratch, 'services.json');
    await writeFile(file, JSON.stringify(manifest));
    return await renderDcat(file);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

async function fixtureDirectory(bytes, digest, openapiBytes, resources) {
  const dcatUrl = 'https://health.example.org/dcat.jsonld';
  const catalog = JSON.parse(bytes);
  const publisher = catalog['dcterms:publisher']?.['foaf:name'];
  const publisherId = catalog['dcterms:publisher']?.['@id'];
  const datasetsById = new Map(
    (catalog['dcat:dataset'] ?? []).map(ds => [ds['@id'], { id: ds['@id'], ...(ds['dcterms:title'] && { title: ds['dcterms:title'] }) }]),
  );
  const fetchedAt = '2026-01-01T00:00:00Z';
  const items = (catalog['dcat:service'] ?? []).map(s => {
    const serviceId = s['@id'];
    const endpointUrl = iriOf(s['dcat:endpointURL']);
    const endpointDescription = iriOf(s['dcat:endpointDescription']);
    const servesDatasets = (s['dcat:servesDataset'] ?? []).map(ref => datasetsById.get(iriOf(ref)) ?? { id: iriOf(ref) });
    return {
      recordId: 'urn:example:record:' + serviceId.split('/').at(-1),
      serviceId,
      serviceKind: 'data-service',
      title: s['dcterms:title'],
      ...(s['dcterms:description'] !== undefined && { description: s['dcterms:description'] }),
      ...(publisher !== undefined && { publisher }),
      ...(publisherId !== undefined && { publisherId }),
      ...(endpointUrl !== undefined && { endpointUrl }),
      ...(endpointDescription !== undefined && { endpointDescription }),
      conformsTo: [],
      ...(servesDatasets.length && { servesDatasets }),
      originId: 'example-dcat',
      originUrl: dcatUrl,
      originContentDigest: digest,
      originFetchedAt: fetchedAt,
    };
  });
  const participant = {
    originId: 'example-dcat',
    originUrl: dcatUrl,
    originContentDigest: digest,
    originFetchedAt: fetchedAt,
    sourceKind: 'dcat',
    ...(publisher !== undefined && { publisher }),
    ...(publisherId !== undefined && { publisherId }),
    serviceCount: items.length,
    datasetCount: datasetsById.size,
  };
  const openapiDoc = JSON.parse(openapiBytes.toString('utf8'));
  const openapiDigest = sha256(openapiBytes);
  const regionOps = openApiOperations(openapiDoc);
  const url = await listen((req, res) => {
    const request = new URL(req.url, 'http://127.0.0.1');
    if (req.method !== 'GET') return reply(res, {}, 404);
    if (request.pathname === '/v1/catalog') {
      const id = request.searchParams.get('serviceId');
      const recordId = request.searchParams.get('recordId');
      const originId = request.searchParams.get('originId');
      const participantId = request.searchParams.get('participantId');
      const serviceKind = request.searchParams.get('serviceKind');
      const matched = items.filter(row =>
        (!id || row.serviceId === id) &&
        (!recordId || row.recordId === recordId) &&
        (!originId || row.originId === originId) &&
        (!participantId || row.participantId === participantId) &&
        (!serviceKind || row.serviceKind === serviceKind));
      return reply(res, { catalogRevision: digest, builtAt: fetchedAt, items: matched });
    }
    if (request.pathname === '/v1/participants') {
      const originId = request.searchParams.get('originId');
      const participantId = request.searchParams.get('participantId');
      const matched = [participant].filter(row =>
        (!originId || row.originId === originId) &&
        (!participantId || row.participantId === participantId));
      return reply(res, { catalogRevision: digest, builtAt: fetchedAt, items: matched });
    }
    if (request.pathname === '/v1/operations') {
      const recordId = request.searchParams.get('recordId');
      const record = items.find(row => row.recordId === recordId);
      if (!record) return reply(res, {}, 404);
      const hasContract = record.endpointDescription === regionsContractUrl;
      return reply(res, {
        catalogRevision: digest,
        builtAt: fetchedAt,
        recordId: record.recordId,
        serviceId: record.serviceId,
        originContentDigest: digest,
        ...(hasContract && { contractUrl: regionsContractUrl, openapiDigest }),
        items: hasContract ? regionOps : [],
      });
    }
    return reply(res, {}, 404);
  }, resources);
  return { url, dcatUrl };
}

export async function startLab({ fixtures = false, independent = false } = {}) {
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
    const dcat = await publication(endpointUrl, { fixtures, independent });
    const statusDoc = JSON.parse(await readFile(new URL('./fixtures/status.openapi.json', import.meta.url), 'utf8'));
    statusDoc.servers = [{ url: endpointUrl }];
    const statusOpenApi = Buffer.from(JSON.stringify(statusDoc, null, 2) + '\n');
    const originContentDigest = sha256(dcat);
    const directory = fixtures
      ? await fixtureDirectory(dcat, originContentDigest, statusOpenApi, resources)
      : await startDiscovery({ dcat, contracts: [{ url: regionsContractUrl, bytes: statusOpenApi }] });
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
      serviceId: 'https://health.example.org/services/regions',
      publisher: 'Ministry of Health',
      publisherId: 'https://health.example.org/ministry',
      originId: 'example-dcat',
      originUrl: directory.dcatUrl,
      originContentDigest,
      openapiDigest: sha256(statusOpenApi),
      endpointUrl,
      path,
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
