'use strict';

const { discovery: { DiscoveryClient } } = require('@registrystack/client-node');

function clientFor(baseUrl, development) {
  if (typeof baseUrl !== 'string' || typeof development !== 'boolean') throw new TypeError('Invalid client options');
  const url = new URL(baseUrl);
  const loopback = ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname);
  if (url.username || url.password || url.search || url.hash ||
      (development && !loopback) || (url.protocol !== 'https:' && !(development && url.protocol === 'http:'))) {
    throw new Error('Invalid Discovery origin');
  }
  return new DiscoveryClient({ baseUrl, refuseDevelopmentPeer: !development });
}

function matchingRecords(client, { catalogRevision, items }, resolution) {
  const matches = [];
  const records = new Set();
  const origins = new Map();
  const urls = new Map();
  for (const item of items) {
    const { recordId, originId, originUrl, originContentDigest, originFetchedAt } = item;
    const previous = origins.get(originId);
    if (records.has(recordId) || (urls.has(originUrl) && urls.get(originUrl) !== originId) ||
        (previous && (previous.originUrl !== originUrl ||
          previous.originContentDigest !== originContentDigest || previous.originFetchedAt !== originFetchedAt))) {
      throw new Error('Inconsistent Discovery record provenance');
    }
    records.add(recordId);
    origins.set(originId, item);
    urls.set(originUrl, originId);

    // Repeated search values match ANY. Each binding must cover ALL required
    // types without combining services or origins.
    const required = resolution?.evidenceTypeIds;
    if (required && !required.every(id => item.evidenceTypeIds.includes(id))) continue;

    // Validate binding identity with the SDK once per unique record. Passing a
    // singleton keeps validation linear when browsing a large catalogue.
    client.selectEvidenceService({ catalogRevision, items: [item] }, {
      recordId, evidenceTypeId: (required ?? item.evidenceTypeIds)[0], ...(resolution && { resolution }),
    });
    matches.push(item);
  }
  return matches;
}

// Build all native SDK objects here, in the host realm. OpenFn can supply
// configuration from another VM. No advertised endpoint is contacted.
async function listEvidence({ baseUrl, requirementId, jurisdiction, development = false }) {
  let client;
  try {
    client = clientFor(baseUrl, development);
  } catch {
    throw new Error('Check the Discovery URL and development setting');
  }
  try {
    const filters = { serviceKind: ['evidence'] };
    let resolution;
    if (requirementId !== undefined) {
      const request = { requirementId };
      if (jurisdiction !== undefined) request.jurisdiction = jurisdiction;
      const mapping = await client.resolveEvidenceTypes(request);
      if (!mapping.alternatives.length) return [];
      resolution = client.selectEvidenceAlternative(mapping);
      filters.evidenceType = resolution.evidenceTypeIds;
      if (resolution.jurisdiction) filters.jurisdiction = [resolution.jurisdiction];
    }
    return matchingRecords(client, await client.searchServices(filters), resolution);
  } catch (error) {
    if (error.kind === 'ambiguous-alternative') {
      throw new Error('Discovery returned multiple evidence alternatives for this requirement');
    }
    throw new Error('Discovery could not retrieve or validate the public Evidence records');
  }
}

module.exports = { listEvidence };
