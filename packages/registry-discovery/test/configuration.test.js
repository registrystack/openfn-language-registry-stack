// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import Ajv from "ajv";
import schema from "../configuration-schema.json" with { type: "json" };

const validate = new Ajv({ strict: true, formats: { password: true } }).compile(schema);
const discovery = { mode: "discovery", baseUrl: "https://directory.example.org/api" };
const participants = { ...discovery, mode: "participants" };
const evidence = { ...discovery, mode: "evidence" };
const xroad = {
  mode: "xroad", baseUrl: "https://security.example.org",
  clientId: "DEV/GOV/456/OpenFn", subsystem: "DEV/GOV/123/Registry",
};
const service = {
  serviceId: "urn:example:regions",
  originId: "ministry", originUrl: "https://provider.example.org/dcat.jsonld",
  originContentDigest: "sha256:" + "a".repeat(64),
  endpointUrl: "https://provider.example.org/api", path: "/v1/regions",
};
const route = { serviceCode: "regions", path: "/v1/regions" };
const { path, ...pins } = service;
const consultation = {
  mode: "consultation", baseUrl: discovery.baseUrl, token: "fixture",
  service: { ...pins, recordId: "urn:example:record", endpointUrl: "https://provider.example.org/govstack/registries" },
  operation: {
    openapiDigest: "sha256:" + "b".repeat(64), operationId: "lookupBirthRegistrations", method: "POST",
    path: "/v1/collections/birth-registrations/lookup", collectionId: "birth-registrations",
    registry: "urn:example:civil", capability: "lookup", contract: "https://registry.example/v1/openapi.yaml",
    view: "birth-summary", selector: "by-tracking-id",
  },
};
const definition = {
  mode: "evidence-definition", baseUrl: "https://evidence.example.org", token: "fixture",
  definition: {
    audience: "urn:example:audience", issuedBy: "urn:example:issuer", providedBy: "urn:example:provider",
    handle: "adult-status", requirement: "urn:example:adult-status", purpose: "eligibility:age",
    evidenceType: "urn:example:age", configurationRevision: "sha256:" + "c".repeat(64),
  },
};

function accepts(config) {
  assert.equal(validate(config), true, "Expected valid " + config.mode + " settings");
}

function rejects(config) {
  assert.equal(validate(config), false, "Expected rejection of invalid settings");
}

test("the documented examples cover all connection modes and satisfy the published schema", () => {
  const guide = readFileSync(new URL("../README.md", import.meta.url), "utf8");
  const modes = new Set();
  for (const [, json] of guide.matchAll(/```json\n([\s\S]+?)\n```/g)) {
    const block = JSON.parse(json);
    const connection = block.configuration ?? block;
    accepts(connection);
    modes.add(connection.mode);
  }
  assert.deepEqual(modes, new Set(schema.oneOf.map(entry => entry.properties.mode.const)));
});

test("participants can narrow large public metadata by origin and participant", () => {
  accepts({ ...participants, filters: { originId: "ministry", participantId: "urn:example:health" } });
  rejects({ ...participants, filters: { token: "unused" } });
  rejects({ ...participants, filters: { originId: "" } });
});

test("each browsing mode requires its own fields and excludes credentials and unrelated settings", () => {
  for (const config of [discovery, participants, evidence, xroad]) {
    accepts(config);
    for (const key of Object.keys(config)) {
      const incomplete = { ...config };
      delete incomplete[key];
      rejects(incomplete);
    }
    for (const field of ["authorization", "token", "headers", "unexpected"]) {
      rejects({ ...config, [field]: {} });
    }
    rejects({ ...config, token: consultation.token });
  }
  rejects({ ...discovery, mode: "unknown" });
  rejects({ ...discovery, clientId: xroad.clientId });
  rejects({ ...xroad, requirementId: "urn:example:adult-status" });
  rejects({ ...evidence, service });
  rejects({ ...participants, service });
});

test("provider checks require dedicated password fields and complete closed pins", () => {
  for (const config of [consultation, definition]) {
    accepts(config);
    const branch = schema.oneOf.find(item => item.properties.mode.const === config.mode);
    assert.equal(branch.properties.token.writeOnly, true);
    assert.equal(branch.properties.token.format, "password");
    for (const token of ["", " ", "Bearer invalid", "invalid\nvalue", {}]) rejects({ ...config, token });
    for (const [key, value] of Object.entries(config)) {
      const { [key]: omitted, ...partial } = config;
      rejects(partial);
      if (typeof value !== "object") continue;
      rejects({ ...config, [key]: { ...value, unexpected: "extra" } });
      for (const field of Object.keys(value)) {
        const { [field]: missing, ...rest } = value;
        rejects({ ...config, [key]: rest });
        rejects({ ...config, [key]: { ...value, [field]: " " } });
      }
    }
  }
  rejects({ ...consultation, definition: definition.definition });
  rejects({ ...definition, service: consultation.service });
  rejects({ ...definition, definition: { ...definition.definition, purpose: "invalid purpose" } });
  rejects({ ...definition, definition: { ...definition.definition, configurationRevision: "unreviewed" } });
  rejects({ ...definition, definition: { ...definition.definition, evidenceType: "urn:example:" + "a".repeat(501) } });
});

test("Consultation settings describe a read and a reviewed Adapter mount, never a public GET route", () => {
  const { service, operation } = consultation;
  accepts({ ...consultation, service: { ...service, endpointUrl: service.endpointUrl + "/" } });
  accepts({ ...consultation, service: { ...service, publisher: "Ministry of Health", publisherId: "https://health.example.org/ministry" } });
  accepts({ ...consultation, operation: { ...operation, contractUrl: "https://provider.example.org/openapi.json" } });
  rejects({ ...consultation, service: { ...service, publisher: "   " } });
  rejects({ ...consultation, service: { ...service, publisherId: "has space" } });
  rejects({ ...consultation, operation: { ...operation, contractUrl: "http://provider.example.org/openapi.json" } });
  // Native OpenSPP endpoints never satisfy Adapter Consultation schema.
  rejects({ ...consultation, service: { ...service, endpointUrl: "https://openspp.example.org/api/v2/spp" } });
  rejects({ ...consultation, operation: { ...operation, path: "/api/v2/spp/Individual/{id}" } });
  rejects({ ...consultation, service: { ...service, path } });
  rejects({ ...consultation, service: { ...service, endpointUrl: service.endpointUrl + "/v1/capabilities" } });
  const { selector, ...common } = operation;
  accepts({ ...consultation, operation: { ...common, capability: "search", search: "by-name",
    operationId: "searchBirthRegistrations", path: "/v1/collections/birth-registrations/search" } });
  accepts({ ...consultation, operation: { ...common, capability: "retrieve", method: "GET",
    operationId: "retrieveBirthRegistrations", path: "/v1/collections/birth-registrations/records/{recordId}" } });
  for (const change of [{ capability: "update" }, { method: "PUT" }, { search: "by-name" },
    { path: "/v1/capabilities" }, { openapiDigest: "bad" }, { contract: "http://example.org/v1" },
    { contract: "https://example.org/latest" }, { registry: "urn:example:" + "a".repeat(2048) }]) {
    rejects({ ...consultation, operation: { ...operation, ...change } });
  }
  const local = { ...consultation, development: true, baseUrl: "http://localhost:38080" };
  rejects(local);
  accepts({ ...local, service: { ...service, endpointUrl: "http://127.0.0.1:8080/govstack/registries" } });
});

test("only Evidence accepts an optional requirement and its jurisdiction", () => {
  const requirementId = "urn:example:adult-status";
  const jurisdiction = "https://example.org/territory/DEU";
  accepts({ ...evidence, requirementId });
  accepts({ ...evidence, requirementId, jurisdiction });
  rejects({ ...evidence, jurisdiction });
  rejects({ ...evidence, requirementId: "adult status" });
  rejects({ ...evidence, requirementId, jurisdiction: "" });
  rejects({ ...discovery, requirementId });
});

test("service approval is complete, literal and specific to one mode", () => {
  for (const [config, approved] of [[discovery, service], [xroad, route]]) {
    accepts({ ...config, service: approved });
    for (const field of Object.keys(approved)) {
      const partial = { ...approved };
      delete partial[field];
      rejects({ ...config, service: partial });
      rejects({ ...config, service: { ...approved, [field]: "  " } });
    }
    for (const path of ["/", "//host", "/../admin", "/v1/.", "/v1//regions", "/v1/*", "/{id}", "/%2e", "/a?b"]) {
      rejects({ ...config, service: { ...approved, path } });
    }
    rejects({ ...config, service: { ...approved, method: "GET" } });
  }
  accepts({ ...discovery, service: {
    ...service, recordId: "urn:example:record:regions", publisher: "Ministry of Health",
    publisherId: "https://health.example.org/ministry", participantId: "urn:dsp:ministry",
  } });
  for (const [field, value] of [["publisher", " "], ["publisherId", "has space"], ["participantId", "has space"], ["recordId", " "]]) {
    rejects({ ...discovery, service: { ...service, [field]: value } });
  }
  rejects({ ...discovery, service: route });
  rejects({ ...xroad, service });
  const { openapiDigest } = consultation.operation;
  accepts({ ...discovery, service: { ...service, openapiDigest } });
  rejects({ ...discovery, service: { ...service, openapiDigest: "invalid" } });
  rejects({ ...xroad, service: { ...route, openapiDigest } });
  rejects({ ...discovery, service: { ...service, originContentDigest: "sha256:" + "X".repeat(64) } });
  rejects({ ...discovery, service: { ...service, originUrl: "https://user@example.org/catalog" } });
});

test("X-Road uses four raw identifier components and one unversioned code", () => {
  assert.match(schema.oneOf.find(item => item.properties.mode.const === "xroad").title, /experimental/i);
  accepts({ ...xroad, subsystem: "DEV/GOV/456/Agency+Office", service: { ...route, serviceCode: "a.b-c" } });
  for (const value of [".", "..", "a/b", "a:b", "a b", "%20", ""]) {
    rejects({ ...xroad, clientId: "DEV/GOV/456/" + value });
    rejects({ ...xroad, subsystem: "DEV/GOV/" + value + "/Registry" });
    rejects({ ...xroad, service: { ...route, serviceCode: value } });
  }
});

test("HTTP requires explicit development and loopback for the directory and approved destination", () => {
  const local = "http://127.0.0.1:38080";
  for (const config of [discovery, participants, evidence, xroad, definition]) {
    for (const baseUrl of [local, "https://localhost", "http://[::1]:8080/api"]) {
      accepts({ ...config, development: true, baseUrl });
    }
    rejects({ ...config, development: true });
    rejects({ ...config, development: null });
    rejects({ ...config, development: "true", baseUrl: local });
    rejects({ ...config, development: true, baseUrl: "http://localhost.example.org" });
    for (const baseUrl of [local, "http://example.org", "https://user@example.org",
      "https://example.org:0", "https://example.org/?q", "https://example.org/#x"]) {
      rejects({ ...config, baseUrl });
    }
  }
  const dev = { ...discovery, development: true, baseUrl: local };
  rejects({ ...dev, service });
  accepts({ ...dev, service: { ...service, endpointUrl: local } });
  accepts({ ...dev, service: { ...service, originUrl: local + "/catalog.json", endpointUrl: local } });
  for (const field of ["originUrl", "endpointUrl"]) {
    for (const url of [local, "http://example.org", "https://user@example.org", "https://example.org/#x"]) {
      rejects({ ...discovery, service: { ...service, [field]: url } });
    }
  }
  rejects({ ...dev, service: { ...service, endpointUrl: local, originUrl: "http://example.org" } });
});
