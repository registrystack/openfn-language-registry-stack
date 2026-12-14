import assert from "node:assert/strict";
import { test } from "node:test";
import { catalog, participantGroups, participants, selection, services } from "../src/directory.js";

const revision = "sha256:" + "a".repeat(64);
const digest = "sha256:" + "b".repeat(64);
const source = {
  participantId: "urn:civil:a+b&c", publisher: "Civil Registry", originId: "catalog/one",
  originUrl: "https://civil.example.org/catalog.json", originContentDigest: digest,
};
const participant = { ...source, serviceCount: 1 };
const service = {
  ...source, recordId: "urn:record:one", serviceId: "urn:service:civil", serviceKind: "data-service",
  title: "Civil registry", endpointUrl: "https://civil.example.org/api",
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
  originContentDigest: digest, openapiDigest,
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

test("unfiltered services retain the mixed catalog and groups use two reads across all origins", async () => {
  const other = { ...source, originId: "other" };
  const second = { ...service, ...other, recordId: "urn:record:other" };
  const empty = { ...participant, originId: "empty", serviceCount: 0 };
  const claims = [participant, { ...other, serviceCount: 1 }, empty];
  const { read, paths } = reader(page(service, evidence), page(...claims), page(second, service));
  assert.deepEqual(await services(read), [service, evidence]);
  assert.deepEqual(await participantGroups(read), [
    { ...participant, services: [service] }, { ...claims[1], services: [second] }, { ...empty, services: [] },
  ]);
  assert.deepEqual(paths, ["/v1/catalog", "/v1/participants", "/v1/catalog?serviceKind=data-service"]);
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

test("participant and origin filters are encoded, intersected and checked on each response", async () => {
  const filters = { participantId: source.participantId, originId: source.originId };
  const query = "originId=catalog%2Fone&participantId=urn%3Acivil%3Aa%2Bb%26c";
  const { read, paths } = reader(page(participant), page(service), page(participant), page(service));
  assert.deepEqual(await participants(read, filters), [participant]);
  assert.deepEqual(await services(read, filters), [service]);
  assert.deepEqual(await participantGroups(read, filters), [{ ...participant, services: [service] }]);
  assert.deepEqual(paths, [
    "/v1/participants?" + query, "/v1/catalog?" + query,
    "/v1/participants?" + query, "/v1/catalog?serviceKind=data-service&" + query,
  ]);
  for (const filter of [{ originId: "wrong" }, { participantId: "wrong" }]) {
    await assert.rejects(participants(reader(page(participant)).read, filter), /filter/);
    await assert.rejects(services(reader(page(service)).read, filter), /filter/);
  }
  for (const filter of [null, [], { originId: " " }, { participantId: ["one"] }, { extra: "unrecognized" }]) {
    await assert.rejects(services(reader().read, filter), /filter/);
  }
});

test("reject malformed or duplicate origins and inconsistent service groups", async () => {
  for (const field of [{ serviceCount: -1 }, { serviceCount: 1.5 }, { participantId: "" },
    { originContentDigest: "" }, { publisher: null }, { originUrl: null }]) {
    await assert.rejects(participants(reader(page({ ...participant, ...field })).read), /participant/);
  }
  await assert.rejects(participants(reader(page(participant, participant)).read), /participant/);
  for (const row of [{ ...service, participantId: "other" }, { ...service, originUrl: "other" },
    { ...service, originId: "other" }, { ...service, publisher: "Other" }, evidence]) {
    const pair = [page(participant), page(row)];
    await assert.rejects(participantGroups(reader(...pair, ...pair).read), /participant|filter/);
  }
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
  assert.deepEqual(await selection(read, service.recordId), { record: service, operations: [operation], openapiDigest });
  assert.deepEqual(paths, ["/v1/catalog?recordId=urn%3Arecord%3Aone", "/v1/operations?recordId=urn%3Arecord%3Aone"]);
  for (const record of [service, evidence]) {
    const empty = { ...page(), recordId: record.recordId, serviceId: record.serviceId, originContentDigest: digest };
    assert.deepEqual(await selection(reader(page(record), empty).read, record.recordId),
      { record, operations: [], openapiDigest: undefined });
  }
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
    { originContentDigest: "bad" }, { openapiDigest: undefined }, { openapiDigest: "bad" }, { items: [] }]) {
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
