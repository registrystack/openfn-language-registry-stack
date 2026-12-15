// SPDX-License-Identifier: Apache-2.0
'use strict';

const { Transport } = require('@registrystack/client/core');
const { Client } = require('@registrystack/client/products/evidence');
const { base } = require('./http.cjs');

const binding = ['audience', 'issuedBy', 'providedBy'];
const pins = ['requirement', 'purpose', 'evidenceType', 'configurationRevision'];
const fields = [...binding, 'handle', ...pins];
// The generated reader tolerates extra properties. Keep the two objects
// that supply the visibility decision closed as specified by Evidence v1.
const documentFields = new Set([
  ...binding, 'schema', 'assuranceProfile', 'maximumHolderBoundBatchSize', 'definitions',
]);
const entryFields = new Set([
  'handle', ...pins, 'kind', 'responseFormats', 'referenceFrameworks', 'subjects', 'concepts',
  'alternatives', 'channel', 'subjectBindingMode',
]);

function validUri(value) {
  return Buffer.byteLength(value) <= 512 && !/[\s\x00-\x1f\x7f]/.test(value) && URL.canParse(value);
}

function checkedDefinition(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Reflect.ownKeys(value).length !== fields.length ||
      !fields.every(key => Object.hasOwn(value, key))) throw new TypeError('Invalid fields');

  // Snapshot the selected values before waiting on the provider.
  const definition = { ...value };
  if (!fields.every(key => typeof definition[key] === 'string') ||
      !binding.every(key => validUri(definition[key])) ||
      !validUri(definition.requirement) || !validUri(definition.evidenceType) ||
      !/^[a-z][a-z0-9._-]{0,127}$/.test(definition.handle) ||
      !/^[a-z][a-z0-9._:-]{0,127}$/.test(definition.purpose) ||
      !/^sha256:[a-f0-9]{64}$/.test(definition.configurationRevision)) {
    throw new TypeError('Invalid definition');
  }
  return definition;
}

const unknown = reason => ({ status: 'unknown', reason });

async function definitionVisibility({ baseUrl, development = false, token, definition }) {
  let client;
  let expected;
  try {
    expected = checkedDefinition(definition);
    if (typeof development !== 'boolean' || typeof token !== 'string' || !token.trim()) {
      throw new TypeError('Invalid provider');
    }
    client = new Client(new Transport({
      baseUrl: base(baseUrl, development), token: () => token,
      refuseDevelopmentPeer: !development, timeoutMs: 10000, maxResponseBytes: 4 * 1024 * 1024,
    }));
  } catch {
    throw new Error('Check the Evidence provider and definition settings');
  }

  let answer;
  try {
    // The generated operation validates the wire schema. Transport uses manual redirects.
    answer = await client.call('listEvidenceDefinitions');
  } catch (error) {
    if ([401, 403].includes(error.status)) return unknown('authentication');
    if ([404, 405, 501].includes(error.status)) return unknown('unsupported');
    if (error.kind === 'unreachable' || error.status === 429) return unknown('unavailable');
    return unknown('invalid-response');
  }
  const { data, headers } = answer;
  if (!headers.get('cache-control')?.split(',').some(value => value.trim().toLowerCase() === 'no-store') ||
      !Object.keys(data).every(key => documentFields.has(key)) ||
      !binding.every(key => validUri(data[key]))) {
    return unknown('invalid-response');
  }
  if (!binding.every(key => data[key] === expected[key])) return unknown('mismatch');

  // A handle selects one whole definition, even when it has alternate channels.
  const handles = new Set();
  let selected;
  for (const item of data.definitions) {
    if (handles.has(item.handle) || !Object.keys(item).every(key => entryFields.has(key)) ||
        !validUri(item.requirement) || !validUri(item.evidenceType)) return unknown('invalid-response');
    handles.add(item.handle);
    if (item.handle === expected.handle) selected = item;
  }
  if (!selected) return unknown('not-listed');
  if (!pins.every(key => selected[key] === expected[key])) return unknown('mismatch');
  return { status: 'visible', reason: 'matched' };
}

module.exports = { definitionVisibility };
