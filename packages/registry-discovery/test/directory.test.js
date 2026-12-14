import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { getPublicService, listServices, metadata } from "../src/index.js";

const digest = "sha256:" + "1".repeat(64);
const dspProfile = "https://w3id.org/dspace/2025/1";
const regions = [{ code: "N", label: "North" }];
const pin = {
  originId: "ministry", serviceId: "https://health.example.org/services/regions",
  publisher: "Ministry of Health", publisherId: "https://health.example.org/ministry",
  originUrl: "https://health.example.org/dcat.jsonld",
  originContentDigest: digest,
};

async function setup(t) {
  const paths = [];
  const server = createServer((request, response) => {
    const path = request.url.split("?")[0];
    paths.push(path);
    assert.equal(request.method, "GET");
    assert.equal(request.headers.authorization, undefined);
    assert.equal(request.headers.cookie, undefined);
    response.setHeader("content-type", "application/json");
    if (path === "/v1/catalog") {
      assert.equal(request.headers["x-road-client"], undefined);
      const params = new URL(request.url, "http://127.0.0.1").searchParams;
      const kind = params.get("serviceKind");
      const id = params.get("serviceId");
      const items = fixture.items.filter(item =>
        (!kind || fixture.ignoreKindFilter || item.serviceKind === kind) &&
        (!id || fixture.ignoreIdFilter || item.serviceId === id));
      return response.end(JSON.stringify({ catalogRevision: digest, items }));
    }
    if (path === "/v1/regions") {
      if (fixture.contentType) response.setHeader("content-type", fixture.contentType);
      if (fixture.status) response.writeHead(fixture.status, { location: "/forbidden" });
      return response.end(fixture.body ?? JSON.stringify(regions));
    }
    response.writeHead(404).end();
  });
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const baseUrl = "http://127.0.0.1:" + server.address().port;
  const configuration = {
    mode: "discovery", baseUrl, development: true,
    service: { ...pin, endpointUrl: baseUrl, path: "/v1/regions" },
  };
  const record = {
    ...pin, recordId: "urn:example:record:1", title: "Regions",
    serviceKind: "data-service", endpointUrl: baseUrl, conformsTo: [],
    originFetchedAt: "2026-01-01T00:00:00Z",
  };
  const fixture = { configuration, paths, items: [record] };
  return fixture;
}

test("editor and listing browse independent services without calling an advertised URL", async t => {
  const { configuration, paths, items } = await setup(t);
  const publicConfig = { ...configuration };
  delete publicConfig.service;
  items.push({ ...items[0], recordId: "urn:example:record:2", originId: "other", title: "Other title" });
  const tree = await metadata(publicConfig);
  assert.deepEqual(tree.children.map(node => node.name), items.map(item => item.recordId));
  assert.match(tree.children[1].label, /Other title/);
  const state = await listServices()({ configuration: publicConfig, data: { input: true } });
  assert.equal(state.data.length, 2);
  assert.equal(state.data[0].originContentDigest, digest);
  await assert.rejects(getPublicService()({ configuration: publicConfig }), /service/);
  assert.deepEqual(paths, ["/v1/catalog", "/v1/catalog"]);
});

test("a fresh exact match is required even after a successful editor preview and call", async t => {
  const { configuration, paths, items } = await setup(t);
  const job = getPublicService();
  await metadata(configuration);
  const result = await job({ configuration, data: { endpointUrl: "https://other.example.org" } });
  assert.deepEqual(result.data, regions);
  assert.deepEqual(paths, ["/v1/catalog", "/v1/catalog", "/v1/regions"]);
  const original = { ...items[0] };
  for (const field of Object.keys(pin).concat("endpointUrl")) {
    items[0] = { ...original, [field]: field === "originContentDigest" ? "sha256:" + "2".repeat(64) : "https://other.example.org" };
    await assert.rejects(job({ configuration }), /service|catalog/i, field);
  }
  for (const claim of ["publisher", "publisherId"]) {
    const removed = { ...original };
    delete removed[claim];
    items[0] = removed;
    await assert.rejects(job({ configuration }), /service|catalog/i, "removed " + claim);
  }
  items[0] = { ...original, participantId: "urn:dsp:unexpected" };
  await assert.rejects(job({ configuration }), /service|catalog/i, "added participantId");
  items[0] = { ...original, serviceKind: "evidence" };
  await assert.rejects(job({ configuration }), /service|catalog/i);
  items[0] = { ...original, serviceKind: "dsp-connector", participantId: "urn:dsp:ministry", conformsTo: [dspProfile] };
  await assert.rejects(job({ configuration }), /service|catalog/i);
  items.splice(0, 1, original, { ...original, recordId: "urn:example:record:3" });
  await assert.rejects(job({ configuration }), /one/);
  assert.equal(paths.filter(path => path === "/v1/regions").length, 1);
});

test("endpointUrl path prefixes are preserved and cannot be escaped by path traversal", async t => {
  const { configuration, items } = await setup(t);
  const prefixed = configuration.service.endpointUrl + "/api";
  items[0] = { ...items[0], endpointUrl: prefixed };
  const server = createServer((req, res) => {
    res.writeHead(req.url === "/api/v1/regions" ? 200 : 404, { "content-type": "application/json" })
      .end(JSON.stringify(regions));
  });
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const prefixedEndpoint = "http://127.0.0.1:" + server.address().port + "/api";
  items[0] = { ...items[0], endpointUrl: prefixedEndpoint };
  const prefixedConfig = { ...configuration, service: { ...configuration.service, endpointUrl: prefixedEndpoint } };
  assert.deepEqual((await getPublicService()({ configuration: prefixedConfig })).data, regions);
  await assert.rejects(getPublicService()({ configuration: {
    ...prefixedConfig, service: { ...prefixedConfig.service, path: "/../v1/regions" },
  } }), /path/);
});

test("independent DCAT services without participantId, publisher or description work and detect added claims", async t => {
  const { configuration, paths, items } = await setup(t);
  const minimalService = {
    originId: pin.originId, serviceId: pin.serviceId, originUrl: pin.originUrl,
    originContentDigest: digest, endpointUrl: configuration.service.endpointUrl, path: "/v1/regions",
  };
  const minimalRecord = {
    recordId: "urn:example:record:minimal", originId: pin.originId, serviceId: pin.serviceId,
    originUrl: pin.originUrl, originContentDigest: digest, endpointUrl: configuration.service.endpointUrl,
    title: "Regions", serviceKind: "data-service", conformsTo: [],
  };
  items.splice(0, items.length, minimalRecord);
  const config = { ...configuration, service: minimalService };
  assert.deepEqual((await getPublicService()({ configuration: config })).data, regions);
  items[0] = { ...minimalRecord, publisher: "Unexpected Publisher" };
  await assert.rejects(getPublicService()({ configuration: config }), /service|catalog/i);
  assert.equal(paths.filter(path => path === "/v1/regions").length, 1);
});

test("ambiguous same serviceId across two origins requires an exact originId match and DSP connectors stay browse-only", async t => {
  const { configuration, paths, items } = await setup(t);
  const secondOrigin = { ...items[0], recordId: "urn:example:record:2", originId: "other-origin" };
  const dspRecord = {
    recordId: "urn:example:record:dsp", serviceId: "https://partner.example.org/connector",
    originId: "partner-dsp", originUrl: "https://partner.example.org/dsp.jsonld", originContentDigest: digest,
    participantId: "urn:dsp:partner", title: "Partner DSP", serviceKind: "dsp-connector",
    endpointUrl: configuration.service.endpointUrl, conformsTo: [dspProfile],
  };
  items.push(secondOrigin, dspRecord);
  const publicConfig = { mode: "discovery", baseUrl: configuration.baseUrl, development: true };
  const tree = await metadata(publicConfig);
  const dspNode = tree.children.find(child => child.name === dspRecord.recordId);
  assert.equal(dspNode.type, "dsp-connector");
  assert.deepEqual(dspNode.children.map(child => child.name), [dspProfile]);
  const missingOrigin = { ...configuration.service };
  delete missingOrigin.originId;
  await assert.rejects(getPublicService()({ configuration: { ...configuration, service: missingOrigin } }));
  await assert.rejects(getPublicService()({ configuration: {
    ...configuration, service: { ...configuration.service, originId: "wrong-origin" },
  } }), /approved service/);
  const dspConfig = {
    ...configuration,
    service: {
      originId: dspRecord.originId, serviceId: dspRecord.serviceId, originUrl: dspRecord.originUrl,
      originContentDigest: digest, participantId: dspRecord.participantId,
      endpointUrl: dspRecord.endpointUrl, path: "/v1/regions",
    },
  };
  await assert.rejects(getPublicService()({ configuration: dspConfig }), /approved service|catalog/i);
  const exact = await getPublicService()({ configuration });
  assert.deepEqual(exact.data, regions);
  assert.equal(paths.filter(path => path === "/v1/regions").length, 1);
});

test("refuse redirects, upstream errors, unreviewed path syntax and insecure origins", async t => {
  const fixture = await setup(t);
  const { configuration, paths } = fixture;
  for (const status of [302, 403, 500]) {
    fixture.status = status;
    await assert.rejects(getPublicService()({ configuration }), /HTTP|refused/);
  }
  assert.equal(paths.includes("/forbidden"), false);
  const reads = paths.length;
  for (const path of ["", "//host", "/../admin", "/%2e%2e", "/v1/*", "/api?who=x", "/v1//foo"]) {
    await assert.rejects(getPublicService()({ configuration: {
      ...configuration, service: { ...configuration.service, path },
    } }), /path/);
  }
  for (const baseUrl of ["http://example.org", "http://127.0.0.1:10?q", "https://user@example.org", "https://example.org/#x"]) {
    await assert.rejects(metadata({ ...configuration, baseUrl }), /URL|loopback/);
  }
  await assert.rejects(metadata({ ...configuration, development: false }), /HTTPS/);
  await assert.rejects(metadata({ ...configuration, mode: "auto" }), /mode/);
  assert.equal(paths.length, reads);
});

test("bound public JSON responses and omit upstream content from errors", async t => {
  const fixture = await setup(t);
  const read = () => getPublicService()({ configuration: fixture.configuration });
  fixture.contentType = "text/html";
  await assert.rejects(read(), /application\/json/);
  fixture.contentType = "application/json; charset=utf-8";
  fixture.body = "unexpected provider output";
  await assert.rejects(read(), { message: "Invalid JSON response" });
  fixture.body = Buffer.from([0x22, 0xff, 0x22]);
  await assert.rejects(read(), { message: "Invalid JSON response" });
  fixture.body = JSON.stringify("x".repeat(4 * 1024 * 1024));
  await assert.rejects(read(), /exceeds 4 MiB/);
});

test("refuse credential fields, mixed modes and incomplete approvals before browsing", async t => {
  const { configuration, paths } = await setup(t);
  for (const fields of [
    { token: "unused" }, { development: null }, { clientId: "DEV/GOV/456/OpenFn" },
    { service: { ...configuration.service, method: "POST" } }, { service: null },
    { service: { ...configuration.service, endpointUrl: "http://example.org" } },
    { service: { ...configuration.service, originUrl: "http://example.org" } },
    { service: { path: "/v1/regions" } },
  ]) {
    await assert.rejects(metadata({ ...configuration, ...fields }));
  }
  assert.deepEqual(paths, []);
});
