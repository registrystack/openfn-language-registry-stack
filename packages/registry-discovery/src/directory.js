// SPDX-License-Identifier: Apache-2.0
export const digest = value => typeof value === "string" && /^sha256:[0-9a-f]{64}$/.test(value);
export const text = value => typeof value === "string" && value.trim() !== "" && !/[\u0000-\u001f\u007f]/u.test(value);
const identifier = value => text(value) && !/\s/u.test(value) && [...value].length <= 4096;

export function catalog(response, { browse = false } = {}) {
  if (!digest(response?.catalogRevision) || !Array.isArray(response.items)) {
    throw new Error("Expected a Registry Discovery service catalog");
  }
  const records = new Set();
  return response.items.filter(row => {
    if (!identifier(row?.recordId) || records.has(row.recordId) || !identifier(row.serviceKind)) {
      throw new Error("Invalid or duplicate service in the catalog");
    }
    records.add(row.recordId);
    if (!["data-service", "evidence"].includes(row.serviceKind)) {
      if (browse) return false;
      throw new Error("Unsupported service kind in the catalog");
    }
    if (![row.title, row.serviceId, row.originId, row.originUrl].every(text) ||
        !digest(row.originContentDigest) ||
        (row.serviceKind === "data-service" && (![row.participantId, row.publisher].every(text) ||
          (row.conformsTo !== undefined && (!Array.isArray(row.conformsTo) || !row.conformsTo.every(text))))) ||
        (row.serviceKind === "evidence" && (!text(row.bindingId) || !Array.isArray(row.evidenceTypeIds) ||
          !row.evidenceTypeIds.length || !row.evidenceTypeIds.every(text)))) {
      throw new Error("Invalid or duplicate service in the catalog");
    }
    return true;
  });
}

function query(filters, dataServicesOnly = false) {
  const fields = ["originId", "participantId"];
  if (!filters || typeof filters !== "object" || Array.isArray(filters) ||
      Object.entries(filters).some(([key, value]) => !fields.includes(key) || !identifier(value))) {
    throw new Error("Use exact originId or participantId filters");
  }
  const params = dataServicesOnly ? ["serviceKind=data-service"] : [];
  for (const key of fields) {
    if (Object.hasOwn(filters, key)) params.push(key + "=" + encodeURIComponent(filters[key]));
  }
  return params.length ? "?" + params.join("&") : "";
}

function filtered(items, filters) {
  for (const [field, value] of Object.entries(filters)) {
    if (items.some(row => row[field] !== value)) throw new Error("Directory response did not match the requested filters");
  }
  return items;
}

export async function services(read, filters = {}) {
  const response = await read("/v1/catalog" + query(filters));
  return filtered(catalog(response, { browse: true }), filters);
}

function claims(response, filters) {
  if (!digest(response?.catalogRevision) || !Array.isArray(response.items)) {
    throw new Error("Expected a Registry Discovery participant listing");
  }
  const origins = new Set();
  for (const row of response.items) {
    if (!identifier(row?.originId) || origins.has(row.originId) || !identifier(row.participantId) ||
        !text(row.publisher) || !text(row.originUrl) || !digest(row.originContentDigest) ||
        !Number.isSafeInteger(row.serviceCount) || row.serviceCount < 0) {
      throw new Error("Invalid or duplicate participant origin");
    }
    origins.add(row.originId);
  }
  return filtered(response.items, filters);
}

export async function participants(read, filters = {}) {
  return claims(await read("/v1/participants" + query(filters)), filters);
}

// A participant claim belongs to one publication. Two origins may claim the
// same participant, and either origin can publish an empty catalog.
export async function participantGroups(read, filters = {}) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const directory = await read("/v1/participants" + query(filters));
    const groups = claims(directory, filters).map(row => ({ ...row, services: [] }));
    const byOrigin = new Map(groups.map(group => [group.originId, group]));
    const listing = await read("/v1/catalog" + query(filters, true));
    const records = filtered(catalog(listing), { ...filters, serviceKind: "data-service" });
    if (directory.catalogRevision !== listing.catalogRevision) continue;
    let drift = false;
    for (const record of records) {
      const group = byOrigin.get(record.originId);
      if (!group || group.participantId !== record.participantId || group.originUrl !== record.originUrl ||
          group.publisher !== record.publisher || group.originContentDigest !== record.originContentDigest) {
        drift = true;
        break;
      }
      group.services.push(record);
    }
    if (!drift && groups.every(group => group.services.length === group.serviceCount)) return groups;
  }
  throw new Error("The participant listing changed or is inconsistent with the catalog. Refresh the directory.");
}

function validPath(path) {
  if (typeof path !== "string" || !path.startsWith("/") || path.length > 2048) return false;
  if (path === "/") return true;
  const parameters = new Set();
  for (const part of path.slice(1).split("/")) {
    if (part === "." || part === "..") return false;
    if (/^[A-Za-z0-9._~-]+$/.test(part)) continue;
    if (!/^\{[A-Za-z0-9._~-]{1,128}\}$/.test(part) || part === "{.}" || part === "{..}" || parameters.has(part)) {
      return false;
    }
    parameters.add(part);
  }
  return true;
}

function operations(response, record) {
  if (!digest(response?.catalogRevision) || !digest(response.originContentDigest) ||
      response.recordId !== record.recordId || response.serviceId !== record.serviceId ||
      !Array.isArray(response.items) || response.items.length > 256 ||
      (response.items.length === 0 ? response.openapiDigest !== undefined :
        !digest(response.openapiDigest) || record.serviceKind !== "data-service" || !text(record.endpointUrl))) {
    throw new Error("Expected an operation listing for the selected service");
  }
  const ids = new Set();
  const endpoints = new Set();
  const templates = new Map();
  for (const item of response.items) {
    const { operationId, method, path, summary } = item ?? {};
    if (typeof operationId !== "string" || !/^[a-zA-Z0-9._-]{1,128}$/.test(operationId) ||
        typeof method !== "string" || !/^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS|TRACE)$/.test(method) ||
        !validPath(path) || ids.has(operationId) ||
        (summary !== undefined && (!text(summary) || /[\u0080-\u009f\u2028\u2029]/u.test(summary) ||
          [...summary].length > 512))) {
      throw new Error("Invalid or duplicate operation in the directory");
    }
    const shape = path.replace(/\{[^}]+\}/g, "{}");
    const endpoint = method + " " + path;
    if (endpoints.has(endpoint) || (templates.has(shape) && templates.get(shape) !== path)) {
      throw new Error("Ambiguous operation path in the directory");
    }
    templates.set(shape, path);
    ids.add(operationId);
    endpoints.add(endpoint);
  }
  return response.items;
}

export async function selection(read, recordId) {
  if (!identifier(recordId)) throw new Error("Specify a single recordId from the catalog");
  const query = "?recordId=" + encodeURIComponent(recordId);
  for (let attempt = 0; attempt < 2; attempt++) {
    const listing = await read("/v1/catalog" + query);
    const records = catalog(listing);
    if (records.length !== 1 || records[0].recordId !== recordId) {
      throw new Error("Expected one matching service record. Refresh the catalog.");
    }
    const [record] = records;
    const response = await read("/v1/operations" + query);
    // The old record may have no endpoint for a newly published operation.
    // Compare snapshots before validating their contents against each other.
    if (digest(response?.catalogRevision) && digest(response.originContentDigest) &&
        (listing.catalogRevision !== response.catalogRevision ||
         record.originContentDigest !== response.originContentDigest)) continue;
    return { record, operations: operations(response, record), openapiDigest: response.openapiDigest };
  }
  throw new Error("The catalog changed while reading operations. Refresh the directory.");
}
