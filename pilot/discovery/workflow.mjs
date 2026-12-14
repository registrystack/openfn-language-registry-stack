import { fileURLToPath } from 'node:url';
import { Worker, parentPort, workerData } from 'node:worker_threads';

const jobs = new Map([
  ['getPublicService', 'getPublicService();'],
  ['listServices', 'listServices();'],
]);

function requireLoopback(url) {
  if (typeof url !== 'string' || !/^http:\/\/127\.0\.0\.1:\d+\/?$/.test(url)) {
    throw new Error('Use an HTTP loopback fixture at 127.0.0.1 for the discovery pilot');
  }
}

export async function runWorkflow(configuration, operation = 'getPublicService') {
  // OpenFn uses vm.SourceTextModule. Supply its flag here so the demo runs
  // with plain Node and the caller does not need experimental VM support.
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), {
      workerData: { discoveryJob: { configuration, operation } },
      execArgv: ['--experimental-vm-modules', '--disable-warning=ExperimentalWarning'],
    });
    worker.once('message', resolve);
    worker.once('error', reject);
    worker.once('exit', () => reject(new Error('OpenFn exited without a result')));
  });
}

if (parentPort && workerData?.discoveryJob) {
  const { configuration, operation } = workerData.discoveryJob;
  if (!jobs.has(operation)) throw new Error('Choose getPublicService or listServices as the pilot operation');
  requireLoopback(configuration?.baseUrl);
  if (operation === 'getPublicService' && configuration.mode === 'discovery') {
    requireLoopback(configuration.service?.endpointUrl);
  }

  const { default: compile } = await import('@openfn/compiler');
  const { default: run } = await import('@openfn/runtime');
  const adaptor = '@openfn/language-registry-discovery';
  const path = fileURLToPath(new URL('../../packages/registry-discovery', import.meta.url));
  const { code } = compile(jobs.get(operation), {
    'add-imports': { adaptors: [{ name: adaptor, exportAll: true }] },
  });
  const result = await run({
    workflow: { steps: [{ id: 'discover', expression: code }], start: 'discover' },
    options: { start: 'discover' },
  }, { configuration, data: {} }, {
    linker: { modules: { [adaptor]: { path } } },
  });
  if (result.errors || result.data == null) throw new Error(`OpenFn ${operation} failed`);
  parentPort.postMessage(result.data);
}
