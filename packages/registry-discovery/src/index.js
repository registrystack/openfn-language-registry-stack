// SPDX-License-Identifier: Apache-2.0
import { createRequire } from "node:module";
import { identifier, listXRoad, validCode } from "./xroad.js";
export * from "@openfn/language-common";

const require = createRequire(import.meta.url);
const { base, reader } = require("./http.cjs");
const digest = value => typeof value === "string" && /^sha256:[0-9a-f]{64}$/.test(value);
const text = value => typeof value === "string" && value.trim() !== "" && !/[\u0000-\u001f\u007f]/u.test(value);
const pins = ["serviceId", "originId", "originUrl", "participantId", "endpointUrl", "originContentDigest"];

function onlyFields(object, names) {
  if (!object || typeof object !== "object" || Array.isArray(object) ||
      Object.keys(object).some(key => !names.includes(key))) {
    throw new Error("Check the settings for this directory mode. Extra fields and credentials are not supported.");
  }
}

function directory(config) {
  if (!["discovery", "evidence", "xroad"].includes(config?.mode)) {
    throw new Error("Choose directory mode discovery, evidence or xroad");
  }
  const { development = false, mode, service } = config;
  const fields = { discovery: ["service"], evidence: ["requirementId", "jurisdiction"],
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
      if (!pins.every(field => text(service[field])) || !digest(service.originContentDigest)) {
        throw new Error("Supply the reviewed service identity, origin, publication digest and endpoint URL");
      }
      base(service.originUrl, development && !service.originUrl.startsWith("https://"));
      approved = base(service.endpointUrl, development);
    }
  }
  return { baseUrl, read: reader(baseUrl, development), development, approved };
}

function catalog(response) {
  if (!digest(response?.catalogRevision) || !Array.isArray(response.items)) {
    throw new Error("Expected a Registry Discovery service catalog");
  }
  const records = new Set();
  return response.items.map(row => {
    if (!["data-service", "evidence"].includes(row?.serviceKind) ||
        ![row.recordId, row.title, row.serviceId, row.originId, row.originUrl].every(text) ||
        !digest(row.originContentDigest) || records.has(row.recordId) ||
        (row.serviceKind === "data-service" && (![row.participantId, row.publisher].every(text) ||
          (row.conformsTo !== undefined && (!Array.isArray(row.conformsTo) || !row.conformsTo.every(text))))) ||
        (row.serviceKind === "evidence" && (!text(row.bindingId) || !Array.isArray(row.evidenceTypeIds) ||
          !row.evidenceTypeIds.length || !row.evidenceTypeIds.every(text)))) {
      throw new Error("Invalid or duplicate service in the catalog");
    }
    records.add(row.recordId);
    return row;
  });
}

async function browse(config) {
  const { read, baseUrl, development } = directory(config);
  if (config.mode === "xroad") return listXRoad(config, read);
  if (config.mode === "evidence") {
    const { listEvidence } = require("./evidence.cjs");
    if (config.jurisdiction !== undefined && !config.requirementId) {
      throw new Error("A jurisdiction needs a requirementId");
    }
    return listEvidence({ baseUrl, development, requirementId: config.requirementId, jurisdiction: config.jurisdiction });
  }
  return catalog(await read("/v1/catalog"));
}

function node(name, label, type, children = []) {
  return { name, label, type, children };
}

// The editor caches this public view. Never use its results for routing.
export async function metadata(configuration) {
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

export function listServices() {
  return async state => ({ ...state, data: await browse(state.configuration) });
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

  const rows = catalog(await read("/v1/catalog?serviceId=" + encodeURIComponent(service.serviceId)));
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
