import { fileURLToPath } from 'node:url';
import { Worker, parentPort, workerData } from 'node:worker_threads';

const jobs = new Map([
  ['getPublicService', 'getPublicService();'],
  ['listServices', 'listServices();'],
  ['checkAccess', 'checkAccess();'],
  ['listParticipants', 'listParticipants();'],
  ['listOperations', 'listOperations({recordId: state.data.recordId});'],
]);

function requireLoopback(url) {
  if (typeof url !== 'string' || !/^https?:\/\/127\.0\.0\.1:\d+(?:\/govstack\/registries)?\/?$/.test(url)) {
    throw new Error('Use a loopback fixture at 127.0.0.1 for the discovery pilot');
  }
}

export async function runWorkflow(configuration, operation = 'getPublicService', recordId) {
  // OpenFn uses vm.SourceTextModule. Supply its flag here so the demo runs
  // with plain Node and the caller does not need experimental VM support.
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), {
      workerData: { discoveryJob: { configuration, operation, recordId } },
      execArgv: ['--experimental-vm-modules', '--disable-warning=ExperimentalWarning'],
    });
    worker.once('message', resolve);
    worker.once('error', reject);
    worker.once('exit', () => reject(new Error('OpenFn exited without a result')));
  });
}

if (parentPort && workerData?.discoveryJob) {
  const { configuration, operation, recordId } = workerData.discoveryJob;
  if (!jobs.has(operation)) throw new Error('Choose a supported pilot operation');
  requireLoopback(configuration?.baseUrl);
  if ((operation === 'getPublicService' && configuration.mode === 'discovery') ||
      (operation === 'checkAccess' && configuration.mode === 'consultation')) {
    requireLoopback(configuration.service?.endpointUrl);
  }

  const { default: compile } = await import('@openfn/compiler');
  const { default: run } = await import('@openfn/runtime');
  const adaptor = '@openfn/language-registry-discovery';
  const path = process.env.DISCOVERY_ADAPTOR_DIR ||
    fileURLToPath(new URL('../../packages/registry-discovery', import.meta.url));
  const { code } = compile(jobs.get(operation), {
    'add-imports': { adaptors: [{ name: adaptor, exportAll: true }] },
  });
  const result = await run({
    workflow: { steps: [{ id: 'discover', expression: code }], start: 'discover' },
    options: { start: 'discover' },
  }, { configuration, data: { recordId } }, {
    linker: { modules: { [adaptor]: { path } } },
  });
  if (Object.hasOwn(result, 'configuration')) throw new Error('OpenFn retained the job configuration');
  if (result.errors || result.data == null) throw new Error(`OpenFn ${operation} failed`);
  parentPort.postMessage(result.data);
}
