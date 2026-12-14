import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { appendFile, cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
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

export async function startPublication(manifest) {
  const catalog = manifest === undefined ? undefined : Buffer.from(manifest);
  const evidence = await readFile(new URL('publication/evidence.jsonld', fixtures));
  const publications = new Map([
    ['/evidence.jsonld', {
      bytes: evidence,
      type: 'application/ld+json;profile="https://registrystack.org/discovery/profile/v1"',
    }],
  ]);
  if (catalog) publications.set('/catalog.json', { bytes: catalog, type: 'application/json' });
  const origin = createServer((request, response) => {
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
  return {
    originUrl: base + '/evidence.jsonld',
    manifestUrl: catalog ? base + '/catalog.json' : undefined,
    async close() {
      if (origin.listening) await promisify(origin.close.bind(origin))();
    },
  };
}

export async function startDiscovery({ manifest } = {}) {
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
    publication = await startPublication(manifest);
    const { originUrl, manifestUrl } = publication;
    await cp(new URL('project', fixtures), project, { recursive: true });
    const origins = join(project, 'origins.yaml');
    await replaceSetting(origins, 'http://127.0.0.1:38090/evidence.jsonld', originUrl);
    if (manifestUrl) {
      await appendFile(origins,
        `  example-manifest:\n    catalogUrl: ${manifestUrl}\n    profile: registry-manifest-catalog/v1\n`);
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
    return { url, originUrl, manifestUrl, packageRoot: output, close };
  } catch (error) {
    await close();
    throw error;
  }
}
