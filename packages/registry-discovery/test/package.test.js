import assert from 'node:assert/strict';
import test from 'node:test';
import manifest from '../package.json' with { type: 'json' };

test('the package exposes the OpenFn adaptor without provider administration tools', async () => {
  assert.deepEqual(Object.keys(manifest.exports), ['.']);
  assert.equal(manifest.bin, undefined);
  const adaptor = await import('@openfn/language-registry-discovery');
  for (const action of ['metadata', 'listParticipants', 'listServices', 'listOperations', 'checkAccess', 'getPublicService']) {
    assert.equal(typeof adaptor[action], 'function', action);
  }
});
