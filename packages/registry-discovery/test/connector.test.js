import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { planRegistration } from "../src/connector.js";
import input from "../../../pilot/discovery/fixtures/connector-input.json" with { type: "json" };

const definitions = "/v1/evidence-definitions";
const origin = "https://evidence.example.org";
const serviceId = "DEV:GOV:123:Registry:evidence";

test("preview disabled REST registration and the one approved endpoint without importing the API", () => {
  const draft = planRegistration(input);
  assert.equal(draft.reviewOnly, true);
  assert.equal(draft.disabled, true);
  assert.match(draft.warning, /wildcard/);
  assert.equal(draft.proposedAssetId, serviceId);
  assert.equal(draft.dataServiceIri, "urn:example:service:evidence");
  assert.deepEqual(draft.registration, {
    method: "POST",
    path: "/api/v1/clients/DEV:GOV:123:Registry/service-descriptions",
    body: { type: "REST", rest_service_code: "evidence", url: origin, ignore_warnings: false },
  });
  assert.deepEqual(draft.endpoints, [{
    operationId: "listEvidenceDefinitions",
    backendUrl: origin + definitions,
    method: "POST",
    path: `/api/v1/services/${serviceId}/endpoints`,
    body: { service_code: "evidence", method: "GET", path: definitions },
  }]);
  assert.doesNotMatch(JSON.stringify(draft), /createEvidence|openapi\.json|service-clients|\/enable/);
});

test("the v1 rendered catalog and source Manifest produce the same preview", () => {
  const service = input.manifest.dataServices[0];
  const manifest = {
    schema_version: "registry-manifest-catalog/v1",
    data_services: [{ id: service.id, iri: service.iri, endpoint_url: origin }],
  };
  assert.deepEqual(planRegistration({ ...input, manifest }), planRegistration(input));
  assert.throws(() => planRegistration({ ...input, manifest: { ...manifest, ...input.manifest } }), /Manifest/);
});

test("select by service ID, map the code independently, order operations without modifying approvals", () => {
  const options = structuredClone(input);
  options.manifest.dataServices.unshift({ id: "other", iri: "urn:example:other", endpointUrl: "https://other.example.org" });
  options.serviceCode = "assertions";
  options.operationIds = Object.freeze(["listEvidenceDefinitions", "createEvidence"]);
  const draft = planRegistration(options);
  assert.equal(draft.registration.body.url, origin);
  assert.equal(draft.proposedAssetId, "DEV:GOV:123:Registry:assertions");
  assert.deepEqual(draft.endpoints[0].body, { service_code: "assertions", method: "POST", path: "/v1/evidence" });
  assert.deepEqual(draft, planRegistration({ ...options, operationIds: options.operationIds.toReversed() }));
});

test("reject ambiguous Manifest projections and require an expanded public IRI", () => {
  for (const iri of [undefined, {}, "ex:evidence", "https://user@example.org", "urn:x"]) {
    const options = structuredClone(input);
    options.manifest.dataServices[0].iri = iri;
    assert.throws(() => planRegistration(options), /render/);
  }
  const options = structuredClone(input);
  const [service] = options.manifest.dataServices;
  options.manifest.dataServices.push({ ...service, id: "other" });
  assert.throws(() => planRegistration(options), /iri/i);
  options.manifest.dataServices[1] = service;
  assert.throws(() => planRegistration(options), /dataServiceId/);
  for (const manifest of [null, {}, { dataServices: [service] }, { ...input.manifest, kind: "Other" }]) {
    assert.throws(() => planRegistration({ ...input, manifest }), /Manifest/);
  }
});

test("refuse malformed identifiers, reserved codes, missing or ambiguous operation approvals", () => {
  for (const operationIds of [undefined, [], [null], ["missing"], ["createEvidence", "createEvidence"]]) {
    assert.throws(() => planRegistration({ ...input, operationIds }), /operationId/);
  }
  for (const serviceCode of ["", "listMethods", "getOpenAPI", "name.v1", "foo/bar", "age_check", "x".repeat(256), 1]) {
    assert.throws(() => planRegistration({ ...input, serviceCode }), /serviceCode/);
  }
  for (const subsystem of ["DEV:GOV:123", "DEV:GOV:123:bad_subsystem", "DEV:GOV:123:x?y"]) {
    assert.throws(() => planRegistration({ ...input, subsystem }), /subsystem/);
  }
  assert.throws(() => planRegistration({ ...input, dataServiceId: "absent" }), /dataServiceId/);
  const options = structuredClone(input);
  options.openapi.paths["/v1/evidence"].post.operationId = "listEvidenceDefinitions";
  assert.throws(() => planRegistration(options), /operationId/);
});

test("refuse unsafe, normalized or non-HTTPS provider URLs", () => {
  for (const endpointUrl of [undefined, {}, "http://example.org", "https:///example.org", "https://user@example.org",
    origin + "?x=1", origin + "#", origin + "/a/../b", origin + "/%2e", origin + "//v1", origin + "/x\\y",
    "https://invalid_host.example.org", "https://[::1]", "https://example.org:65536",
    origin + "/a\u0000b", origin + "/" + "x".repeat(256)]) {
    const options = structuredClone(input);
    options.manifest.dataServices[0].endpointUrl = endpointUrl;
    assert.throws(() => planRegistration(options), /endpointUrl/);
  }
});

test("only map literal paths from concrete OpenAPI operations", () => {
  const item = input.openapi.paths[definitions];
  for (const path of ["/**", "/v1/*", "/v1/{id}", "/../v1", "//v1", "/a%2fb", "/v1?x=1", "/v1/./x"]) {
    const openapi = { ...input.openapi, paths: { [path]: item } };
    assert.throws(() => planRegistration({ ...input, openapi }), /path/);
  }
  for (const openapi of [null, {}, { ...input.openapi, openapi: "2.0" }, { ...input.openapi, paths: [] },
    { ...input.openapi, paths: { [definitions]: { ...item, $ref: "external.json" } } }]) {
    assert.throws(() => planRegistration({ ...input, openapi }), /OpenAPI/);
  }
});

test("X-Road appends the literal route to a matching base URL, including a declared prefix", () => {
  const options = structuredClone(input);
  const service = options.manifest.dataServices[0];
  service.endpointUrl = origin + "/provider/";
  assert.throws(() => planRegistration(options), /server/);
  const item = options.openapi.paths[definitions];
  options.openapi.servers = [{ url: service.endpointUrl }];
  assert.equal(planRegistration(options).endpoints[0].backendUrl, origin + "/provider" + definitions);
  item.servers = [{ url: origin }];
  assert.throws(() => planRegistration(options), /server/);
  item.get.servers = [{ url: service.endpointUrl }];
  assert.equal(planRegistration(options).endpoints[0].body.path, definitions);
  for (const servers of [[], [null], false, [item.get.servers[0], { url: origin }], [{ url: "https://other.example.org" }]]) {
    item.get.servers = servers;
    assert.throws(() => planRegistration(options), /server/);
  }
});

test("the executable accepts only a file for preview and never echoes parse errors or partial output", () => {
  const bin = fileURLToPath(new URL("../bin/plan-connector.js", import.meta.url));
  const fixture = fileURLToPath(new URL("../../../pilot/discovery/fixtures/connector-input.json", import.meta.url));
  const run = (...args) => spawnSync(process.execPath, [bin, ...args], { encoding: "utf8" });
  const result = run(fixture);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), planRegistration(input));
  assert.match(run("--help").stdout, /registry-plan-connector/);
  for (const args of [[], ["--apply"], [fixture, "--apply"], [bin], [bin + ".missing"]]) {
    const error = run(...args);
    assert.equal(error.status, 1);
    assert.equal(error.stdout, "");
    assert.match(error.stderr, /registry-plan-connector/);
    assert.doesNotMatch(error.stderr, /SyntaxError|node:|#!|\.missing/);
  }
});
