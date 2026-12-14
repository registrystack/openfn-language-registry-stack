// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import test from "node:test";
import Ajv from "ajv";
import schema from "../configuration-schema.json" with { type: "json" };

const validate = new Ajv({ strict: true }).compile(schema);
const discovery = { mode: "discovery", baseUrl: "https://directory.example.org/api" };
const evidence = { ...discovery, mode: "evidence" };
const xroad = {
  mode: "xroad", baseUrl: "https://security.example.org",
  clientId: "DEV/GOV/456/OpenFn", subsystem: "DEV/GOV/123/Registry",
};
const service = {
  serviceId: "urn:example:regions", participantId: "urn:example:ministry",
  originId: "ministry", originUrl: "https://provider.example.org/catalog.json",
  originContentDigest: "sha256:" + "a".repeat(64),
  endpointUrl: "https://provider.example.org/api", path: "/v1/regions",
};
const route = { serviceCode: "regions", path: "/v1/regions" };

function accepts(config) {
  assert.equal(validate(config), true, JSON.stringify(validate.errors));
}

function rejects(config) {
  assert.equal(validate(config), false, JSON.stringify(config));
}

test("each browsing mode requires its own fields and excludes credentials and unrelated settings", () => {
  for (const config of [discovery, evidence, xroad]) {
    accepts(config);
    for (const key of Object.keys(config)) {
      const incomplete = { ...config };
      delete incomplete[key];
      rejects(incomplete);
    }
    for (const field of ["authorization", "token", "headers", "unexpected"]) {
      rejects({ ...config, [field]: {} });
    }
  }
  rejects({ ...discovery, mode: "unknown" });
  rejects({ ...discovery, clientId: xroad.clientId });
  rejects({ ...xroad, requirementId: "urn:example:adult-status" });
  rejects({ ...evidence, service });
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
  rejects({ ...discovery, service: route });
  rejects({ ...xroad, service });
  rejects({ ...discovery, service: { ...service, originContentDigest: "sha256:" + "X".repeat(64) } });
  rejects({ ...discovery, service: { ...service, originUrl: "https://user@example.org/catalog" } });
});

test("X-Road uses four raw identifier components and one unversioned code", () => {
  accepts({ ...xroad, subsystem: "DEV/GOV/456/Agency+Office", service: { ...route, serviceCode: "a.b-c" } });
  for (const value of [".", "..", "a/b", "a:b", "a b", "%20", ""]) {
    rejects({ ...xroad, clientId: "DEV/GOV/456/" + value });
    rejects({ ...xroad, subsystem: "DEV/GOV/" + value + "/Registry" });
    rejects({ ...xroad, service: { ...route, serviceCode: value } });
  }
});

test("HTTP requires explicit development and loopback for the directory and approved destination", () => {
  const local = "http://127.0.0.1:38080";
  for (const config of [discovery, evidence, xroad]) {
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
