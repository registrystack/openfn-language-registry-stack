import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const fixtures = new URL('./fixtures/', import.meta.url);
const host = '127.0.0.1';

export function registryCommand(tool, args, environment = process.env, platform = process.platform) {
  const env = { ...environment };
  if (!env.DISCOVERY_BIN_DIR) {
    const prefix = { 'registry-manifest': ['manifest'], discoveryctl: ['discovery'], discovery: ['discovery', 'serve'] };
    return { file: 'rstack', args: [...prefix[tool], ...args], env };
  }
  // macOS strips DYLD_* when npm launches its shell. Reuse Registry Stack's
  // Cargo runtime setting for locally built binaries only.
  if (platform === 'darwin' && env.REGISTRY_CARGO_RUNTIME_LIBRARY_PATH) {
    env.DYLD_LIBRARY_PATH = [env.REGISTRY_CARGO_RUNTIME_LIBRARY_PATH, env.DYLD_LIBRARY_PATH].filter(Boolean).join(':');
  }
  return { file: join(env.DISCOVERY_BIN_DIR, tool), args, env };
}

export async function runRegistry(tool, args) {
  const command = registryCommand(tool, args);
  const { stdout } = await promisify(execFile)(command.file, command.args, { env: command.env, timeout: 30000 });
  return stdout;
}

export async function renderDcat(metadataFile) {
  return runRegistry('registry-manifest', ['render', metadataFile, '--artifact-format', 'dcat']);
}

export async function selectOpenApi(openapiFile, operationIds, endpointUrl) {
  return runRegistry('registry-manifest', [
    'select-openapi', openapiFile,
    ...(endpointUrl ? ['--server', endpointUrl] : []),
    ...operationIds.flatMap(id => ['--operation', id]),
  ]);
}

async function listen(server) {
  server.listen(0, host);
  await once(server, 'listening');
  return host + ':' + server.address().port;
}

async function replaceSetting(file, original, replacement) {
  const yaml = await readFile(file, 'utf8');
  if (!yaml.includes(original)) throw new Error('Unexpected Discovery tutorial setting in ' + file);
  await writeFile(file, yaml.replace(original, replacement));
}

async function ready(url, child) {
  for (let i = 0; i < 200; i++) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error('Discovery exited before readiness: ' + (child.exitCode ?? child.signalCode));
    }
    try {
      const response = await fetch(url + '/ready', { redirect: 'error', signal: AbortSignal.timeout(1000) });
      if (response.ok && (await response.json()).status === 'ready') return;
    } catch (error) {
      if (error.cause?.code !== 'ECONNREFUSED') throw error;
    }
    await delay(50);
  }
  throw new Error('Discovery did not become ready');
}

export async function startPublication(options = {}) {
  const normalized = typeof options === 'string' || Buffer.isBuffer(options) ? { dcat: options } : options;
  const { dcat, dsp, dspPath = '/dsp', extraOrigins = [] } = normalized;
  const evidence = await readFile(new URL('publication/evidence.jsonld', fixtures));
  const publications = new Map([
    ['/evidence.jsonld', {
      bytes: evidence,
      type: 'application/ld+json;profile="https://registrystack.org/discovery/profile/v1"',
    }],
  ]);
  if (dcat !== undefined) {
    publications.set('/dcat.jsonld', { bytes: Buffer.from(dcat), type: 'application/ld+json' });
  }
  const dspBytes = dsp !== undefined ? Buffer.from(dsp) : undefined;
  if (dspBytes !== undefined) {
    const versionDoc = Buffer.from(JSON.stringify({
      protocolVersions: [{ binding: 'HTTPS', path: dspPath, version: '2025-1' }],
    }));
    publications.set('/.well-known/dspace-version', { bytes: versionDoc, type: 'application/json' });
  }
  const extraPaths = new Map();
  for (const origin of extraOrigins) {
    const path = origin.path ?? '/' + origin.id + '.jsonld';
    publications.set(path, {
      bytes: Buffer.from(origin.bytes),
      type: origin.contentType ?? 'application/ld+json',
    });
    extraPaths.set(origin.id, path);
  }
  const dspCatalogPath = dspPath.replace(/\/$/, '') + '/catalog/request';
  const origin = createServer((request, response) => {
    if (dspBytes !== undefined && request.method === 'POST' && request.url === dspCatalogPath) {
      response.writeHead(200, {
        'content-type': 'application/json',
        'content-length': dspBytes.length,
      }).end(dspBytes);
      return;
    }
    const publication = publications.get(request.url);
    if (request.method !== 'GET' || !publication) {
      response.writeHead(404).end();
      return;
    }
    const { type, bytes } = publication;
    response.writeHead(200, {
      'content-type': type,
      'content-length': bytes.length,
    }).end(bytes);
  });
  const base = 'http://' + await listen(origin);
  const originUrls = Object.fromEntries([...extraPaths].map(([id, path]) => [id, base + path]));
  return {
    originUrl: base + '/evidence.jsonld',
    dcatUrl: dcat !== undefined ? base + '/dcat.jsonld' : undefined,
    dspUrl: dspBytes !== undefined ? base : undefined,
    dspPath: dspBytes !== undefined ? dspPath : undefined,
    originUrls,
    async close() {
      if (origin.listening) await promisify(origin.close.bind(origin))();
    },
  };
}

function originYamlEntry(id, { catalogUrl, profile, contracts = [], dsp }) {
  const lines = [
    `  ${id}:`,
    `    catalogUrl: ${catalogUrl}`,
    `    profile: ${profile}`,
  ];
  if (dsp) {
    lines.push('    dsp:');
    lines.push(`      path: ${dsp.path}`);
    if (dsp.serviceId) lines.push(`      serviceId: ${dsp.serviceId}`);
  }
  if (contracts.length) {
    lines.push('    contracts:');
    for (const contract of contracts) {
      lines.push(`      - url: ${contract.url}`);
      lines.push(`        contractFile: ${contract.contractFile}`);
    }
  }
  return lines.join('\n') + '\n';
}

async function materializeContracts(project, prefix, contracts = []) {
  if (!contracts.length) return [];
  const dir = join(project, 'contracts');
  await mkdir(dir, { recursive: true });
  const resolved = [];
  for (let i = 0; i < contracts.length; i++) {
    const { url, bytes, contractFile } = contracts[i];
    const name = `${prefix}-${i}.json`;
    const target = join(dir, name);
    if (bytes !== undefined) {
      await writeFile(target, Buffer.from(bytes));
    } else if (contractFile !== undefined) {
      await cp(contractFile, target);
    } else {
      throw new Error('Each contract entry needs bytes or contractFile');
    }
    resolved.push({ url, contractFile: `contracts/${name}` });
  }
  return resolved;
}

export async function startDiscovery({
  dcat,
  dcatOriginId = 'example-dcat',
  contracts = [],
  dsp,
  dspOriginId = 'example-dsp',
  origins: extraOrigins = [],
  includeDefaultDcat = false,
} = {}) {
  const scratch = await mkdtemp(resolve(process.env.DISCOVERY_SCRATCH || tmpdir(), 'discovery-'));
  const project = join(scratch, 'project');
  const runtime = join(project, 'runtime.yaml');
  const output = join(scratch, 'package');
  let child;
  let exited;
  let publication;

  async function close() {
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      child.kill();
      const force = setTimeout(() => child.kill('SIGKILL'), 12000);
      try {
        await exited;
      } finally {
        clearTimeout(force);
      }
    }
    await publication?.close();
    await rm(scratch, { recursive: true, force: true });
  }

  try {
    const dcatBytes = dcat !== undefined ? dcat
      : includeDefaultDcat ? await readFile(new URL('dcat-catalog.jsonld', fixtures)) : undefined;
    publication = await startPublication({ dcat: dcatBytes, dsp, extraOrigins });
    const { originUrl, dcatUrl, dspUrl, originUrls } = publication;
    await cp(new URL('project', fixtures), project, { recursive: true });
    const originsFile = join(project, 'origins.yaml');
    if (includeDefaultDcat && dcat === undefined && dsp === undefined && !extraOrigins.length && !contracts.length) {
      await replaceSetting(originsFile, 'http://127.0.0.1:38090/evidence.jsonld', originUrl);
      await replaceSetting(originsFile, 'http://127.0.0.1:38090/dcat.jsonld', dcatUrl);
    } else {
      let yaml = [
        'apiVersion: id.registrystack.org/formats/discovery/origins/v1',
        'kind: DiscoveryOrigins',
        'origins:',
      ].join('\n') + '\n';
      yaml += originYamlEntry('tutorial-evidence', { catalogUrl: originUrl, profile: 'registry-discovery-v1' });
      if (dcatUrl) {
        const dcatContracts = await materializeContracts(project, dcatOriginId, contracts);
        yaml += originYamlEntry(dcatOriginId, { catalogUrl: dcatUrl, profile: 'dcat-jsonld', contracts: dcatContracts });
      }
      if (dspUrl) {
        yaml += originYamlEntry(dspOriginId, {
          catalogUrl: dspUrl,
          profile: 'dsp-2025-1',
          dsp: { path: publication.dspPath },
        });
      }
      for (const extra of extraOrigins) {
        const extraContracts = await materializeContracts(project, extra.id, extra.contracts);
        yaml += originYamlEntry(extra.id, {
          catalogUrl: originUrls[extra.id],
          profile: extra.profile ?? 'dcat-jsonld',
          contracts: extraContracts,
        });
      }
      await writeFile(originsFile, yaml);
    }
    const reservation = createServer();
    const address = await listen(reservation);
    try {
      await replaceSetting(runtime, '127.0.0.1:38080', address);
      await runRegistry('discoveryctl', [
        'package', '--project', project, '--output', output, '--posture', 'development',
      ]);
    } finally {
      await promisify(reservation.close.bind(reservation))();
    }
    const command = registryCommand('discovery', ['--runtime-config', runtime, '--posture', 'development']);
    child = spawn(command.file, command.args, {
      env: { ...command.env, DISCOVERY_PACKAGE_ROOT: output },
      stdio: ['ignore', 'ignore', 'inherit'],
    });
    await once(child, 'spawn');
    exited = once(child, 'exit');
    const url = 'http://' + address;
    await ready(url, child);
    return { url, originUrl, dcatUrl, dspUrl, originUrls, packageRoot: output, close };
  } catch (error) {
    await close();
    throw error;
  }
}
