// SPDX-License-Identifier: Apache-2.0
import { createRequire } from "node:module";
import { identifier, listXRoad, validCode } from "./xroad.js";
import { digest, text, catalog, participants, participantGroups, services, selection } from "./directory.js";
import { consultationVisibility, validateConsultation } from "./consultation.js";
export * from "@openfn/language-common";

const require = createRequire(import.meta.url);
const { base, reader } = require("./http.cjs");
const pins = ["serviceId", "originId", "originUrl", "participantId", "endpointUrl", "originContentDigest"];

function onlyFields(object, names) {
  if (!object || typeof object !== "object" || Array.isArray(object) ||
      Object.keys(object).some(key => !names.includes(key))) {
    throw new Error("Check the settings for this directory mode. Extra fields and credentials are not supported.");
  }
}

function approvedEndpoint(service, development) {
  if (!pins.every(field => text(service[field])) || !digest(service.originContentDigest)) {
    throw new Error("Supply the reviewed service identity, origin, publication digest and endpoint URL");
  }
  base(service.originUrl, development && !service.originUrl.startsWith("https://"));
  return base(service.endpointUrl, development);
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
    onlyFields(service, mode === "xroad" ? ["serviceCode", "path"] : [...pins, "path"]);
    checkPath(service.path);
    if (mode === "xroad") {
      if (!validCode(service.serviceCode)) throw new Error("Check the approved X-Road serviceCode");
    } else {
      approved = approvedEndpoint(service, development);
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
      node(group.originId, group.publisher + " (" + group.participantId + ", " + group.originId + ")", "participant",
        group.services.map(row => node(row.recordId, row.title, row.serviceKind)))));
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

  const rows = catalog(await read("/v1/catalog?serviceId=" + encodeURIComponent(service.serviceId) +
    "&serviceKind=data-service"));
  const matches = rows.filter(row => row.serviceKind === "data-service" && row.originId === service.originId &&
    row.serviceId === service.serviceId);
  if (matches.length !== 1 || !pins.every(field => matches[0][field] === service[field])) {
    throw new Error("Expected one unchanged approved service. Review the current catalog before updating the connection.");
  }
  // Only the locally approved URL and literal path can receive traffic. No
  // response from a directory or preceding job can choose a destination.
  return reader(approved, development)(service.path);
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
  onlyFields(config.service, [...pins, "recordId"]);
  const service = { ...config.service };
  const operation = { ...config.operation };
  validateConsultation(operation);
  const endpoint = approvedEndpoint(service, development);
  if (!text(service.recordId) || endpoint === baseUrl || !endpoint.endsWith("/govstack/registries")) {
    throw new Error("Supply the reviewed record ID and the Adapter base ending in /govstack/registries");
  }
  let selected;
  try {
    selected = await selection(reader(baseUrl, development), service.recordId);
  } catch {
    return unknown("directory");
  }
  if (selected.record.serviceKind !== "data-service" || !pins.every(key => selected.record[key] === service[key]) ||
      selected.openapiDigest !== operation.openapiDigest ||
      !selected.operations.some(row => row.operationId === operation.operationId &&
        row.method === operation.method && row.path === operation.path)) return unknown("stale");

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
