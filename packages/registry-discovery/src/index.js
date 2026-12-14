// SPDX-License-Identifier: Apache-2.0
import { createRequire } from "node:module";
import { URL } from "node:url";
import { identifier, listXRoad, validCode } from "./xroad.js";
import {
  digest, text, recordIdentifier, catalog, namedOperation,
  participants, participantGroups, services, selection, readOperations,
} from "./directory.js";
import { consultationVisibility, validateConsultation } from "./consultation.js";
export * from "@openfn/language-common";

const require = createRequire(import.meta.url);
const { base, reader } = require("./http.cjs");
const requiredPins = ["serviceId", "originId", "originUrl", "endpointUrl", "originContentDigest"];
const optionalClaims = ["publisher", "publisherId", "participantId"];
const servicePins = [...requiredPins, ...optionalClaims];

function onlyFields(object, names) {
  if (!object || typeof object !== "object" || Array.isArray(object) ||
      Object.keys(object).some(key => !names.includes(key))) {
    throw new Error("Check the settings for this directory mode. Extra fields and credentials are not supported.");
  }
}

function approvedEndpoint(service, development) {
  if (!requiredPins.every(field => text(service[field])) || !digest(service.originContentDigest) ||
      (service.publisher !== undefined && !text(service.publisher)) ||
      (service.publisherId !== undefined && !recordIdentifier(service.publisherId)) ||
      (service.participantId !== undefined && !recordIdentifier(service.participantId)) ||
      (service.recordId !== undefined && !recordIdentifier(service.recordId))) {
    throw new Error("Supply the reviewed service identity, origin, publication digest and endpoint URL");
  }
  base(service.originUrl, development && !service.originUrl.startsWith("https://"));
  return base(service.endpointUrl, development);
}

function approvedTarget(approvedBase, path) {
  checkPath(path);
  const baseUrl = new URL(approvedBase);
  const target = new URL(approvedBase + path);
  const prefix = baseUrl.pathname.replace(/\/$/, "");
  if (target.origin !== baseUrl.origin || target.search || target.hash ||
      target.username || target.password || target.pathname !== prefix + path ||
      (prefix && !target.pathname.startsWith(prefix + "/"))) {
    throw new Error("Choose a literal service path within the configured endpointUrl");
  }
  return path;
}

function directory(config) {
  if (!["discovery", "participants", "evidence", "xroad"].includes(config?.mode)) {
    throw new Error("Choose a public directory mode for browsing");
  }
  const { development = false, mode, service } = config;
  const fields = { discovery: ["service"], participants: ["filters"], evidence: ["requirementId", "jurisdiction"],
    xroad: ["clientId", "subsystem", "service"] };
  onlyFields(config, ["baseUrl", "mode", "development", ...fields[mode]]);
  if (typeof development !== "boolean") throw new Error("Use a boolean development setting");
  const baseUrl = base(config.baseUrl, development);
  let approved;
  if (service !== undefined) {
    onlyFields(service, mode === "xroad" ? ["serviceCode", "path"] : [...servicePins, "recordId", "path", "openapiDigest"]);
    checkPath(service.path);
    if (mode === "xroad") {
      if (!validCode(service.serviceCode)) throw new Error("Check the approved X-Road serviceCode");
    } else {
      if (service.openapiDigest !== undefined && !digest(service.openapiDigest)) {
        throw new Error("Supply the reviewed SHA-256 openapiDigest for the public GET");
      }
      approved = approvedEndpoint(service, development);
      approvedTarget(approved, service.path);
    }
  }
  return { baseUrl, read: reader(baseUrl, development), development, approved };
}

function publicDirectory(config) {
  const result = directory(config);
  if (!["discovery", "participants"].includes(config.mode)) {
    throw new Error("Choose Registry Discovery to browse participants or operations");
  }
  return result.read;
}

async function browse(config, filters = config?.filters ?? {}) {
  if (["discovery", "participants"].includes(config?.mode)) return services(publicDirectory(config), filters);
  onlyFields(filters, []);
  const { read, baseUrl, development } = directory(config);
  if (config.mode === "xroad") return listXRoad(config, read);
  if (config.mode === "evidence") {
    const { listEvidence } = require("./evidence.cjs");
    if (config.jurisdiction !== undefined && !config.requirementId) {
      throw new Error("A jurisdiction needs a requirementId");
    }
    return listEvidence({ baseUrl, development, requirementId: config.requirementId, jurisdiction: config.jurisdiction });
  }
}

function node(name, label, type, children = []) {
  return { name, label, type, children };
}

function participantLabel(group) {
  const heading = group.publisher ?? group.publisherId ?? group.originId;
  const details = [];
  if (group.participantId) details.push(group.participantId);
  if (heading !== group.originId) details.push(group.originId);
  return details.length ? `${heading} (${details.join(", ")})` : heading;
}

function serviceLabel(row, group) {
  if (row.publisher === group.publisher && row.publisherId === group.publisherId) return row.title;
  const publisher = [row.publisher, row.publisherId].filter(Boolean).join(", ");
  return publisher ? row.title + " (published by " + publisher + ")" : row.title;
}

// The editor caches this public view. Never use its results for routing.
export async function metadata(configuration) {
  if (["consultation", "evidence-definition"].includes(configuration?.mode)) {
    // Lightning can request metadata for any credential. No access result or
    // configuration field may enter the shared editor tree.
    return node("access", "Check access in a job", "directory");
  }
  if (configuration?.mode === "participants") {
    const groups = await participantGroups(publicDirectory(configuration), configuration.filters);
    return node("participants", "Participants", "directory", groups.map(group =>
      node(group.originId, participantLabel(group), "participant",
        group.services.map(row => node(row.recordId, serviceLabel(row, group), row.serviceKind)))));
  }
  const entries = await browse(configuration);
  const children = entries.map(row => {
    if (configuration.mode === "xroad") {
      return node(row.serviceCode, row.serviceCode, row.serviceType, row.endpoints.map(endpoint => {
        const name = endpoint.method + " " + endpoint.path;
        return node(name, name, endpoint.allowed ? "listed in allowedMethods" : "no exact listing in allowedMethods");
      }));
    }
    const types = row.serviceKind === "evidence" ? row.evidenceTypeIds : row.conformsTo ?? [];
    return node(row.recordId, row.title + " (" + row.originId + ")", row.serviceKind,
      types.map(id => node(id, id, row.serviceKind === "evidence" ? "evidence type" : "profile")));
  });
  return node("services", "Services", "directory", children);
}

export function listServices(filters) {
  return async state => ({ ...state, data: await browse(state.configuration, filters) });
}

export function listParticipants(filters) {
  return async state => ({ ...state, data: await participants(publicDirectory(state.configuration),
    filters ?? state.configuration.filters) });
}

export function listOperations(options) {
  return async state => {
    onlyFields(options, ["recordId"]);
    return { ...state, data: await selection(publicDirectory(state.configuration), options.recordId) };
  };
}

function checkPath(path) {
  if (typeof path !== "string" || !/^([/][A-Za-z0-9._~-]+)+$/.test(path) ||
      path.split("/").some(part => part === "." || part === "..")) {
    throw new Error("Choose a literal service path beginning with /, without templates or a query");
  }
}

async function readPublic(config) {
  const { read, development, approved } = directory(config);
  const { service } = config;
  if (!service || config.mode === "evidence") throw new Error("Configure an approved public service");
  if (config.mode === "xroad") {
    const listed = await listXRoad(config, read);
    const selected = listed.find(s => s.serviceCode === service.serviceCode);
    if (!selected?.endpoints.some(e => e.method === "GET" && e.path === service.path && e.allowed)) {
      throw new Error("X-Road allowedMethods did not confirm the approved GET endpoint");
    }
    const prefix = "/r1/" + identifier(config.subsystem, "subsystem") + "/" + encodeURIComponent(service.serviceCode);
    return read(prefix + service.path, { headers: { "X-Road-Client": identifier(config.clientId, "clientId") } });
  }

  const listing = await read("/v1/catalog?serviceId=" + encodeURIComponent(service.serviceId) +
    "&serviceKind=data-service");
  const rows = catalog(listing);
  const matches = rows.filter(row => row.serviceKind === "data-service" && row.originId === service.originId &&
    row.serviceId === service.serviceId &&
    (service.recordId === undefined || row.recordId === service.recordId));
  if (matches.length !== 1 || !servicePins.every(field => matches[0][field] === service[field])) {
    throw new Error("Expected one unchanged approved service. Review the current catalog before updating the connection.");
  }
  // Discovery indexes contracts only for services with an endpointDescription.
  // A link alone does not mean the operator has approved a contract.
  const [record] = matches;
  if (record.endpointDescription !== undefined || service.openapiDigest !== undefined) {
    const detail = await readOperations(read, record, listing.catalogRevision);
    if (!detail || detail.openapiDigest !== service.openapiDigest ||
        (service.openapiDigest !== undefined && (detail.contractUrl !== record.endpointDescription ||
          !detail.operations.some(item => item.method === "GET" && item.path === service.path)))) {
      throw new Error("Review the current OpenAPI contract, service.openapiDigest and exact GET path before calling this service.");
    }
  }
  // Only the locally approved URL and literal path can receive traffic. No
  // response from a directory or preceding job can choose a destination.
  return reader(approved, development)(approvedTarget(approved, service.path));
}

export function getPublicService() {
  return async state => ({ ...state, data: await readPublic(state.configuration) });
}

const unknown = reason => ({ status: "unknown", reason });

async function visibility(config) {
  const { mode, token, development = false } = config ?? {};
  if (!["consultation", "evidence-definition"].includes(mode) || typeof development !== "boolean" ||
      typeof token !== "string" || !/^[A-Za-z0-9._~+/-]+=*$/.test(token)) {
    throw new Error("Choose a dedicated provider connection with a bearer token");
  }
  const common = ["mode", "baseUrl", "development", "token"];
  const baseUrl = base(config.baseUrl, development);
  if (mode === "evidence-definition") {
    onlyFields(config, [...common, "definition"]);
    const { definitionVisibility } = require("./definitions.cjs");
    return definitionVisibility({ baseUrl, development, token, definition: config.definition });
  }

  onlyFields(config, [...common, "service", "operation"]);
  onlyFields(config.service, [...servicePins, "recordId"]);
  const service = { ...config.service };
  const operation = { ...config.operation };
  validateConsultation(operation);
  if (operation.contractUrl !== undefined) {
    base(operation.contractUrl, development && !operation.contractUrl.startsWith("https://"));
  }
  const endpoint = approvedEndpoint(service, development);
  if (!recordIdentifier(service.recordId) || endpoint === baseUrl || !endpoint.endsWith("/govstack/registries")) {
    throw new Error("Supply the reviewed record ID and the Adapter base ending in /govstack/registries");
  }
  let selected;
  try {
    selected = await selection(reader(baseUrl, development), service.recordId);
  } catch {
    return unknown("directory");
  }
  if (selected.record.serviceKind !== "data-service" ||
      !servicePins.every(key => selected.record[key] === service[key]) ||
      selected.openapiDigest !== operation.openapiDigest ||
      (operation.contractUrl !== undefined && selected.contractUrl !== operation.contractUrl)) {
    return unknown("stale");
  }
  let matched;
  try {
    matched = namedOperation(selected, operation.operationId);
  } catch {
    return unknown("stale");
  }
  if (matched.method !== operation.method || matched.path !== operation.path) {
    return unknown("stale");
  }

  // Only this fixed request can carry the provider credential. Neither the
  // advertised API nor its operations are a source of request URLs.
  let document;
  try {
    document = await reader(endpoint, development)("/v1/capabilities", {
      headers: { authorization: "Bearer " + token, "cache-control": "no-store" },
      requireNoStore: true,
    });
  } catch (error) {
    if ([401, 403].includes(error.status)) return unknown("authentication");
    if ([404, 405, 501].includes(error.status)) return unknown("unsupported");
    return unknown(error.invalidResponse ? "invalid-response" : "unavailable");
  }
  return consultationVisibility(document, operation);
}

export function checkAccess() {
  return async state => ({ ...state, data: await visibility(state.configuration) });
}
