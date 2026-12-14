// SPDX-License-Identifier: Apache-2.0
import { Buffer } from "node:buffer";
import { URL } from "node:url";

// Registry Adapter's generated Consultation OpenAPI uses literal collections.
// These templates identify the selected operation. They are never executed.
const reads = {
  retrieve: { method: "GET", suffix: "records/{recordId}" },
  list: { method: "GET", suffix: "records" },
  lookup: { method: "POST", suffix: "lookup", input: "selector", names: "selectors" },
  search: { method: "POST", suffix: "search", input: "search", names: "searches" },
};
const identifier = value => typeof value === "string" && /^[a-z][a-z0-9-]{0,127}$/.test(value);
const namedInput = value => typeof value === "string" && /^[A-Za-z][A-Za-z0-9_-]{0,127}$/.test(value);

function fields(value, keys) {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function validUri(value, contract = false) {
  if (typeof value !== "string" || Buffer.byteLength(value) > 2048 || /[\s\p{Cc}?#\\]/u.test(value)) return false;
  if (!contract && /^urn:[^:]+:[^:]/.test(value)) return true;
  if (!/^https:\/\/[^/]/.test(value) || !URL.canParse(value)) return false;
  const url = new URL(value);
  return !url.username && !url.password && (!contract || /\/v?[0-9]/.test(url.pathname));
}

function operationId(capability, collectionId) {
  return capability + collectionId.split("-").map(part => part.charAt(0).toUpperCase() + part.slice(1)).join("");
}

function validContractUrl(value) {
  if (typeof value !== "string" || Buffer.byteLength(value) > 2048 || /[\s\p{Cc}?#\\]/u.test(value)) return false;
  if (!/^https?:\/\/[^/]/.test(value) || !URL.canParse(value)) return false;
  const url = new URL(value);
  return !url.username && !url.password && url.port !== "0";
}

function validPin(pin) {
  if (!identifier(pin?.capability) || !Object.hasOwn(reads, pin.capability)) return false;
  const read = reads[pin.capability];
  const keys = ["openapiDigest", "operationId", "method", "path", "collectionId", "registry", "capability", "contract", "view"];
  if (read.input) keys.push(read.input);
  if (Object.hasOwn(pin, "contractUrl")) {
    keys.push("contractUrl");
    if (!validContractUrl(pin.contractUrl)) return false;
  }
  return fields(pin, keys) && typeof pin.openapiDigest === "string" && /^sha256:[0-9a-f]{64}$/.test(pin.openapiDigest) &&
    identifier(pin.collectionId) && identifier(pin.view) && validUri(pin.registry) && validUri(pin.contract, true) &&
    pin.operationId === operationId(pin.capability, pin.collectionId) && pin.operationId.length <= 128 &&
    pin.method === read.method && pin.path === "/v1/collections/" + pin.collectionId + "/" + read.suffix &&
    (!read.input || namedInput(pin[read.input]));
}

export function validateConsultation(operation) {
  if (!validPin(operation)) throw new Error("Check the reviewed Registry Adapter Consultation operation.");
}

function validWrite(write, capability, collectionId) {
  const update = capability === "update";
  if (!fields(write, update ? ["idempotencyReplayWindow", "companionRead"] : ["idempotencyReplayWindow"]) ||
      !Number.isInteger(write.idempotencyReplayWindow) ||
      write.idempotencyReplayWindow < 1 || write.idempotencyReplayWindow > 31536000) return false;
  const companion = write.companionRead;
  return !update || (fields(companion, ["operationId", "view"]) && identifier(companion.view) &&
    companion.operationId === operationId("retrieve", collectionId) && companion.operationId.length <= 128);
}

function validEntry(entry, collectionId) {
  if (!identifier(entry?.capability) || !validUri(entry.contract, true) ||
      entry.operationId !== operationId(entry.capability, collectionId) || entry.operationId.length > 128) return false;
  const keys = ["operationId", "contract", "family", "capability"];
  if (entry.family === "write") {
    return ["create", "update"].includes(entry.capability) && fields(entry, [...keys, "write"]) &&
      validWrite(entry.write, entry.capability, collectionId);
  }
  if (entry.family !== "consultation" || !identifier(entry.view)) return false;
  // The public contract marks capability as extensible. An unfamiliar read
  // can appear alongside ours, but only a known read can be selected.
  if (!Object.hasOwn(reads, entry.capability)) {
    return !["create", "update"].includes(entry.capability) && /^[A-Za-z][A-Za-z0-9]*$/.test(entry.operationId) &&
      fields(entry, [...keys, "view"]);
  }
  const { names } = reads[entry.capability];
  if (names) keys.push(names);
  return fields(entry, [...keys, "view"]) && (!names ||
    (Array.isArray(entry[names]) && entry[names].length === 1 && namedInput(entry[names][0])));
}

// Validate the entire caller-filtered document before accepting a match.
// A write's companionRead describes a dependency, never an admitted read.
function validDocument(document) {
  if (!fields(document, ["collections"]) && !(fields(document, ["collections", "operations"]) &&
      Array.isArray(document.operations) && document.operations.length === 0)) return false;
  if (!Array.isArray(document.collections) || document.collections.length > 64) return false;
  const collections = new Set();
  const operations = new Set();
  for (const collection of document.collections) {
    if (!fields(collection, ["collectionId", "registry", "operations"]) ||
        !identifier(collection.collectionId) || collections.has(collection.collectionId) || !validUri(collection.registry) ||
        !Array.isArray(collection.operations) || !collection.operations.length || collection.operations.length > 16) return false;
    collections.add(collection.collectionId);
    let view;
    for (const entry of collection.operations) {
      if (!validEntry(entry, collection.collectionId) || operations.has(entry.operationId)) return false;
      operations.add(entry.operationId);
      const listedView = entry.view ?? entry.write.companionRead?.view;
      if (view && listedView && view !== listedView) return false;
      view ??= listedView;
    }
  }
  return true;
}

export function consultationVisibility(document, operation) {
  if (!validDocument(document)) return { status: "unknown", reason: "invalid-response" };
  if (!validPin(operation)) return { status: "unknown", reason: "mismatch" };
  const collection = document.collections.find(row => row.collectionId === operation.collectionId);
  const entry = collection?.operations.find(row => row.operationId === operation.operationId);
  if (!entry) return { status: "unknown", reason: "not-listed" };
  const { input, names } = reads[operation.capability];
  if (collection.registry !== operation.registry || entry.family !== "consultation" ||
      entry.capability !== operation.capability || entry.contract !== operation.contract || entry.view !== operation.view ||
      (input && entry[names][0] !== operation[input])) return { status: "unknown", reason: "mismatch" };
  return { status: "visible", reason: "matched" };
}
