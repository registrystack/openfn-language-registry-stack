import assert from "node:assert/strict";
import { test } from "node:test";
import { catalog, namedOperation, participantGroups, participants, selection, services } from "../src/directory.js";

const revision = "sha256:" + "a".repeat(64);
const digest = "sha256:" + "b".repeat(64);
const dspProfile = "https://w3id.org/dspace/2025/1";
const contractUrl = "https://civil.example.org/openapi.json";
const source = {
  publisher: "Civil Registry", publisherId: "https://civil.example.org/office", originId: "catalog/one",
  originUrl: "https://civil.example.org/dcat.jsonld", originContentDigest: digest,
  originFetchedAt: "2026-01-01T00:00:00Z",
};
const participant = { ...source, sourceKind: "dcat", serviceCount: 1, datasetCount: 1 };
const service = {
  ...source, recordId: "urn:record:one", serviceId: "urn:service:civil", serviceKind: "data-service",
  title: "Civil registry", endpointUrl: "https://civil.example.org/api", endpointDescription: contractUrl,
  conformsTo: [], servesDatasets: [{ id: "https://civil.example.org/datasets/births", title: "Births", titleLanguage: "en" }],
};
const dspSource = {
  participantId: "urn:dsp:partner:a+b&c", publisher: "Partner Space", publisherId: "https://partner.example.org/org",
  originId: "dsp/partner", originUrl: "https://partner.example.org/dsp.jsonld", originContentDigest: digest,
  originFetchedAt: "2026-01-01T00:00:00Z",
};
const dspParticipant = { ...dspSource, sourceKind: "dsp", serviceCount: 1, datasetCount: 1 };
const dspService = {
  ...dspSource, recordId: "urn:record:dsp", serviceId: "https://partner.example.org/connector",
  serviceKind: "dsp-connector", title: "Partner DSP Connector", endpointUrl: "https://partner.example.org/dsp",
  conformsTo: [dspProfile],
};
const evidence = {
  serviceKind: "evidence", recordId: "urn:record:two", serviceId: "urn:service:evidence",
  originId: "evidence", originUrl: "https://civil.example.org/evidence", originContentDigest: digest,
  title: "Evidence", bindingId: "urn:binding:one", evidenceTypeIds: ["urn:evidence:birth"],
};
const operation = { operationId: "lookupBirth", method: "GET", path: "/births/{id}", summary: "Look up a birth" };
const openapiDigest = "sha256:" + "c".repeat(64);
const page = (...items) => ({ catalogRevision: revision, items });
const listing = {
  ...page(operation), recordId: service.recordId, serviceId: service.serviceId,
  originContentDigest: digest, contractUrl, openapiDigest,
};

function reader(...responses) {
  const paths = [];
  const read = async path => {
    paths.push(path);
    assert.ok(responses.length, "Unexpected additional directory read");
    return responses.shift();
  };
  return { read, paths };
}

test("unfiltered services retain data-service, evidence and dsp-connector while groups keep origins distinct", async () => {
  const other = { ...source, originId: "other" };
  const second = { ...service, ...other, recordId: "urn:record:other" };
  const empty = { ...participant, originId: "empty", serviceCount: 0, datasetCount: 0 };
  const claims = [participant, { ...participant, ...other, serviceCount: 1 }, empty, dspParticipant];
  const { read, paths } = reader(page(service, evidence, dspService), page(...claims), page(second, service));
  assert.deepEqual(await services(read), [service, evidence, dspService]);
  assert.deepEqual(await participantGroups(read), [
    { ...participant, services: [service] },
    { ...claims[1], services: [second] },
    { ...empty, services: [] },
    { ...dspParticipant, services: [] },
  ]);
  assert.deepEqual(paths, ["/v1/catalog", "/v1/participants", "/v1/catalog?serviceKind=data-service"]);
});

test("independent DCAT services without participantId, publisher, publisherId or description are accepted", async () => {
  const minimalOrigin = {
    originId: "independent", originUrl: "https://independent.example.org/dcat.jsonld",
    originContentDigest: digest, originFetchedAt: "2026-01-01T00:00:00Z",
  };
  const minimalParticipant = { ...minimalOrigin, sourceKind: "dcat", serviceCount: 1, datasetCount: 0 };
  const minimalService = {
    ...minimalOrigin, recordId: "urn:record:independent", serviceId: "https://independent.example.org/api",
    serviceKind: "data-service", title: "Independent API", endpointUrl: "https://independent.example.org/v1",
    conformsTo: [],
  };
  const { read } = reader(page(minimalService), page(minimalParticipant), page(minimalService));
  assert.deepEqual(await services(read), [minimalService]);
  assert.deepEqual(await participantGroups(read), [{ ...minimalParticipant, services: [minimalService] }]);
  for (const invalid of [
    { ...minimalService, description: "" },
    { ...minimalService, publisher: "  " },
    { ...minimalService, publisherId: "has space" },
    { ...minimalService, participantId: "" },
    { ...minimalService, servesDatasets: ["not-an-object"] },
    { ...minimalService, servesDatasets: [{ title: "Missing id" }] },
    { ...minimalService, servesDatasets: [{ id: "urn:ds:1", title: "" }] },
  ]) {
    await assert.rejects(services(reader(page(invalid)).read), /catalog/);
  }
});

test("DSP connectors require explicit participantId and DSP profile, browse cleanly and fail ordinary selection", async () => {
  assert.deepEqual(await services(reader(page(dspService)).read), [dspService]);
  assert.throws(() => catalog(page(dspService)), /catalog/);
  await assert.rejects(selection(reader(page(dspService)).read, dspService.recordId), /catalog/);
  const withoutParticipant = { ...dspService };
  delete withoutParticipant.participantId;
  for (const bad of [
    withoutParticipant,
    { ...dspService, conformsTo: [] },
    { ...dspService, conformsTo: ["https://example.org/other"] },
  ]) {
    await assert.rejects(services(reader(page(bad)).read), /catalog/);
  }
});

test("only an exact DSP profile in an array identifies a connector, including when browsing", async () => {
  const similar = dspProfile + "/context.jsonld";
  const ordinary = { ...service, conformsTo: [similar] };
  const connector = { ...dspService, conformsTo: ["https://example.org/other", dspProfile] };
  assert.deepEqual(await services(reader(page(ordinary, connector)).read), [ordinary, connector]);
  assert.deepEqual(catalog(page(ordinary)), [ordinary]);
  await assert.rejects(services(reader(page({ ...dspService, conformsTo: [similar] })).read), /catalog/);
  for (const row of [service, dspService]) {
    for (const conformsTo of [dspProfile, null, [null, dspProfile], [[dspProfile]]]) {
      await assert.rejects(services(reader(page({ ...row, conformsTo })).read), /catalog/);
    }
  }
  const mislabeled = { ...service, conformsTo: [similar, dspProfile] };
  assert.throws(() => catalog(page(mislabeled)), /DSP/);
  await assert.rejects(services(reader(page(mislabeled)).read), /DSP/);
});

test("browsing skips unfamiliar service kinds but preserves record uniqueness and strict selection", async () => {
  const other = { serviceKind: "future", recordId: "urn:record:other" };
  const builtAt = "2026-01-01T00:00:00Z";
  const current = { ...participant, originFetchedAt: builtAt };
  const mixed = { ...page(service, other, evidence), builtAt };
  assert.deepEqual(await services(reader(mixed).read), [service, evidence]);
  assert.deepEqual(await participants(reader({ ...page(current), builtAt }).read), [current]);
  assert.throws(() => catalog(mixed), /catalog/);
  await assert.rejects(selection(reader(page(other)).read, other.recordId), /catalog/);
  for (const invalid of [{ ...other, recordId: service.recordId }, { ...other, recordId: "" },
    { ...other, serviceKind: null }, { ...service, title: null }]) {
    await assert.rejects(services(reader(page(invalid, service)).read), /catalog/);
  }
});

test("participant and origin filters are encoded, intersected and never match absent participantId", async () => {
  const filters = { participantId: dspSource.participantId, originId: dspSource.originId };
  const query = "originId=dsp%2Fpartner&participantId=urn%3Adsp%3Apartner%3Aa%2Bb%26c";
  const { read, paths } = reader(page(dspParticipant), page(dspService), page(dspParticipant), page());
  assert.deepEqual(await participants(read, filters), [dspParticipant]);
  assert.deepEqual(await services(read, filters), [dspService]);
  assert.deepEqual(await participantGroups(read, filters), [{ ...dspParticipant, services: [] }]);
  assert.deepEqual(paths, [
    "/v1/participants?" + query, "/v1/catalog?" + query,
    "/v1/participants?" + query, "/v1/catalog?serviceKind=data-service&" + query,
  ]);
  for (const filter of [{ originId: "wrong" }, { participantId: "wrong" }, { participantId: dspSource.participantId }]) {
    await assert.rejects(participants(reader(page(participant)).read, filter), /filter/);
    await assert.rejects(services(reader(page(service)).read, filter), /filter/);
  }
  for (const filter of [null, [], { originId: " " }, { participantId: ["one"] }, { extra: "unrecognized" }]) {
    await assert.rejects(services(reader().read, filter), /filter/);
  }
});

test("reject malformed or duplicate origins and inconsistent service groups", async () => {
  for (const field of [
    { serviceCount: -1 }, { serviceCount: 1.5 }, { datasetCount: -1 }, { sourceKind: "other" },
    { sourceKind: undefined }, { participantId: "" }, { publisherId: "bad id" },
    { originContentDigest: "" }, { publisher: null }, { originUrl: null },
  ]) {
    await assert.rejects(participants(reader(page({ ...participant, ...field })).read), /participant/);
  }
  const missingDspId = { ...dspParticipant };
  delete missingDspId.participantId;
  await assert.rejects(participants(reader(page(missingDspId)).read), /participant/);
  await assert.rejects(participants(reader(page(participant, participant)).read), /participant/);
  for (const row of [
    { ...service, participantId: "other" },
    { ...service, originUrl: "other" },
    { ...service, originId: "other" },
    { ...service, originContentDigest: "sha256:" + "f".repeat(64) },
    evidence,
  ]) {
    const pair = [page(participant), page(row)];
    await assert.rejects(participantGroups(reader(...pair, ...pair).read), /participant|filter/);
  }
  const perServicePublisher = { ...service, publisher: "Agency", publisherId: "https://agency.example.org/org" };
  const [grouped] = await participantGroups(reader(page(participant), page(perServicePublisher)).read);
  assert.equal(grouped.publisher, participant.publisher);
  assert.equal(grouped.services[0].publisher, "Agency");
  assert.equal(grouped.services[0].publisherId, "https://agency.example.org/org");
  const incomplete = [page(participant), page()];
  await assert.rejects(participantGroups(reader(...incomplete, ...incomplete).read), /participant/);
});

test("a provider can publish its first endpoint and operation between the two reads", async () => {
  const prior = { ...service, originContentDigest: "sha256:" + "d".repeat(64) };
  delete prior.endpointUrl;
  const { read, paths } = reader(page(prior), listing, page(service), listing);
  const detail = await selection(read, service.recordId);
  assert.deepEqual(detail.record, service);
  assert.deepEqual(detail.operations, [operation]);
  assert.equal(paths.length, 4);
});

test("selection reads the exact record and operations without calling the published path", async () => {
  const { read, paths } = reader(page(service), listing);
  assert.deepEqual(await selection(read, service.recordId),
    { record: service, operations: [operation], openapiDigest, contractUrl });
  assert.deepEqual(paths, ["/v1/catalog?recordId=urn%3Arecord%3Aone", "/v1/operations?recordId=urn%3Arecord%3Aone"]);
  for (const record of [service, evidence]) {
    const empty = { ...page(), recordId: record.recordId, serviceId: record.serviceId, originContentDigest: digest };
    assert.deepEqual(await selection(reader(page(record), empty).read, record.recordId),
      { record, operations: [], openapiDigest: undefined, contractUrl: undefined });
  }
});

test("operations may omit operationId when browsing, while namedOperation refuses unnamed operations", async () => {
  const unnamed = { method: "GET", path: "/v1/status", summary: "Service status" };
  const detail = await selection(reader(page(service), { ...listing, items: [operation, unnamed] }).read, service.recordId);
  assert.deepEqual(detail.operations, [operation, unnamed]);
  assert.deepEqual(namedOperation(detail, operation.operationId), operation);
  for (const id of [undefined, "", "GET /v1/status", "getStatus", "missing"]) {
    assert.throws(() => namedOperation(detail, id), /operationId/i);
  }
  await assert.rejects(
    selection(reader(page(service), { ...listing, items: [unnamed, { ...unnamed }] }).read, service.recordId),
    /ambiguous|operation/i,
  );
  await assert.rejects(
    selection(reader(page(service), { ...listing, items: [{ method: "GET", path: "/items/{a}" }, { method: "POST", path: "/items/{b}" }] }).read,
      service.recordId),
    /ambiguous|operation/i,
  );
});

test("each joined read retries both pages once on revision or source digest drift", async () => {
  for (const field of ["originContentDigest", "catalogRevision"]) {
    const stale = field === "catalogRevision" ? { ...page(service), catalogRevision: openapiDigest }
      : page({ ...service, originContentDigest: openapiDigest });
    for (const [load, first, second] of [
      [participantGroups, page(participant), stale],
      [read => selection(read, service.recordId), page(service), { ...listing, [field]: openapiDigest }],
    ]) {
      const fresh = load === participantGroups ? page(service) : listing;
      const recovered = reader(first, second, first, fresh);
      await load(recovered.read);
      assert.equal(recovered.paths.length, 4);
      assert.deepEqual(recovered.paths.slice(0, 2), recovered.paths.slice(2));
      const persistent = reader(first, second, first, second);
      await assert.rejects(load(persistent.read), /changed|inconsistent/i);
      assert.equal(persistent.paths.length, 4);
    }
  }
});

test("unknown, ambiguous, mismatched and unsupported selections fail explicitly", async () => {
  for (const recordId of [null, "", "not an id", "a".repeat(4097)]) {
    await assert.rejects(selection(reader().read, recordId), /recordId/);
  }
  for (const records of [page(), page(evidence), page(service, evidence)]) {
    await assert.rejects(selection(reader(records).read, service.recordId), /record/);
  }
  for (const change of [{ serviceId: "other" }, { recordId: "other" }, { catalogRevision: "bad" },
    { originContentDigest: "bad" }, { openapiDigest: undefined }, { openapiDigest: "bad" },
    { contractUrl: undefined }, { contractUrl: "not-a-url" }, { contractUrl: "https://other.example.org/openapi.json" },
    { items: [] }, { items: [], openapiDigest: undefined }]) {
    await assert.rejects(selection(reader(page(service), { ...listing, ...change }).read, service.recordId), /operation/i);
  }
  const unsupported = async path => {
    if (path.startsWith("/v1/catalog?")) return page(service);
    throw new Error("GET refused (HTTP 404)");
  };
  await assert.rejects(selection(unsupported, service.recordId), /404/);
});

test("bound operation descriptions and reject ambiguous IDs, paths and methods", async () => {
  for (const items of [
    [null], [operation, { ...operation, path: "/other" }], [operation, { ...operation, operationId: "other" }],
    [operation, { ...operation, operationId: "other", path: "/births/{key}" }],
    Array.from({ length: 257 }, (_, i) => ({ operationId: "x" + i, method: "POST", path: "/" + i })),
    ...[{ operationId: "x".repeat(129) }, { operationId: "bad id" }, { method: "get" }, { method: "CONNECT" },
      { summary: "two\nlines" }, { summary: "x".repeat(513) }, { path: "/" + "x".repeat(2048) },
      { summary: "two\u2028lines" }, { path: "/{..}" }, { path: "/{key}/{key}" }, { path: "/{" + "a".repeat(129) + "}" },
      { path: "https://other.example.org" }, { path: "/births/{id}.json" }, { path: "/../api" }, { path: "/?x" },
    ].map(change => [{ ...operation, ...change }]),
  ]) {
    await assert.rejects(selection(reader(page(service), { ...listing, items }).read, service.recordId), /operation/i);
  }
});

test("methods may share a path but cannot rename its template parameters", async () => {
  const paired = { ...operation, operationId: "updateBirth", method: "PATCH" };
  const load = other => selection(reader(page(service), { ...listing, items: [operation, other] }).read, service.recordId);
  assert.deepEqual((await load(paired)).operations, [operation, paired]);
  await assert.rejects(load({ ...paired, path: "/births/{name}" }), /ambiguous/i);
});

test("accept publisher-selected root paths, whole templates and bounded Unicode summaries", async () => {
  const items = [
    { operationId: "check", path: "/", method: "HEAD" },
    { operationId: "R_1.a-b", path: "/~a/{k._~-}", method: "PATCH", summary: "Read" },
    { operationId: "x".repeat(128), path: "/" + "a".repeat(2047), method: "GET", summary: "é".repeat(512) },
  ];
  const result = await selection(reader(page(service), { ...listing, items }).read, service.recordId);
  assert.deepEqual(result.operations, items);
});
