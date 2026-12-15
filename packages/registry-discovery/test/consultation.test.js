import assert from "node:assert/strict";
import { test } from "node:test";
import { consultationVisibility, validateConsultation } from "../src/consultation.js";

// Pins from the generated OpenAPI of Adapter's OpenCRVS and DHIS2 Consultation examples.
const contract = "https://registry.example/contracts/1.0.0-draft/openapi.yaml";
const lookup = {
  openapiDigest: "sha256:be158f709c71103afd855c5258aff2a244f42fccc570b83e8eb26070eac37c20",
  operationId: "lookupBirthRegistrations", method: "POST", path: "/v1/collections/birth-registrations/lookup",
  collectionId: "birth-registrations", registry: "https://registry.example/registries/civil",
  capability: "lookup", contract, view: "birth-summary", selector: "by-tracking-id",
};
const search = {
  openapiDigest: "sha256:ffa885972e07787fa1c7684970aac04d8987b2c24195c92b730a771d91b5fd0a",
  operationId: "searchPeopleSummary", method: "POST", path: "/v1/collections/people-summary/search",
  collectionId: "people-summary", registry: "https://registry.example/registries/people",
  capability: "search", contract, view: "person-summary", search: "by-org-unit",
};
const { selector, ...birth } = lookup;
const retrieve = { ...birth, capability: "retrieve", operationId: "retrieveBirthRegistrations",
  method: "GET", path: "/v1/collections/birth-registrations/records/{recordId}" };
const civil = {
  collectionId: "birth-registrations", registry: "https://registry.example/registries/civil",
  operations: [
    { operationId: "retrieveBirthRegistrations", family: "consultation", capability: "retrieve",
      contract, view: "birth-summary" },
    { operationId: "lookupBirthRegistrations", family: "consultation", capability: "lookup",
      contract, view: "birth-summary", selectors: ["by-tracking-id"] },
  ],
};
const people = {
  collectionId: "people-summary", registry: "https://registry.example/registries/people",
  operations: [
    { operationId: "listPeopleSummary", family: "consultation", capability: "list",
      contract, view: "person-summary" },
    { operationId: "searchPeopleSummary", family: "consultation", capability: "search",
      contract, view: "person-summary", searches: ["by-org-unit"] },
  ],
};
const visible = { status: "visible", reason: "matched" };
const unknown = reason => ({ status: "unknown", reason });

test("match the exact reviewed OpenCRVS or DHIS2 read operation", () => {
  const { search: name, ...summary } = search;
  const list = { ...summary, capability: "list", operationId: "listPeopleSummary",
    method: "GET", path: "/v1/collections/people-summary/records" };
  for (const pin of [lookup, { ...lookup, contractUrl: "https://registry.example/openapi.json" }, retrieve, search, list]) {
    validateConsultation(pin);
    assert.deepEqual(consultationVisibility({ collections: [civil, people] }, pin), visible);
  }
});

test("require a complete, internally consistent Consultation pin with a fixed safe error", () => {
  for (const key of Object.keys(lookup)) {
    const { [key]: omitted, ...partial } = lookup;
    assert.throws(() => validateConsultation(partial), /Consultation operation/, key);
  }
  for (const change of [
    { openapiDigest: "bad" }, { operationId: "lookupPeople" }, { method: "GET" }, { family: "write" },
    { path: "/v1/collections/people/lookup" }, { collectionId: "birth_registrations" },
    { path: lookup.path + "?a=1" }, { selector: ["by-tracking-id"] }, { selector: " " },
    { search: "by-person" }, { registry: "urn:only" }, { registry: "https://user@registry.example" },
    { contract: "https://registry.example/latest" }, { contract: contract + "#unreviewed" },
    { view: "a".repeat(129) }, { extra: "private input" }, { contractUrl: "not-a-url" }, { contractUrl: "https://user@registry.example/openapi.json" },
    { capability: "create", operationId: "createBirthRegistrations", path: "/v1/collections/birth-registrations/records" },
  ]) {
    assert.throws(() => validateConsultation({ ...lookup, ...change }),
      { message: "Check the reviewed Registry Adapter Consultation operation." });
  }
  for (const pin of [null, [], {}, { ...search, search: undefined }, { ...search, selector: "other" }]) {
    assert.throws(() => validateConsultation(pin), /Consultation operation/);
  }
});

test("absence and changed identity or named input never establish visibility", () => {
  for (const collections of [[], [people], [{ ...civil, operations: [civil.operations[0]] }]]) {
    assert.deepEqual(consultationVisibility({ collections }, lookup), unknown("not-listed"));
  }
  for (const change of [{ registry: "urn:example:other" }, { contract: "https://registry.example/v2" },
    { view: "other" }, { selector: "by-name" }]) {
    assert.deepEqual(consultationVisibility({ collections: [civil] }, { ...lookup, ...change }), unknown("mismatch"));
  }
  assert.deepEqual(consultationVisibility({ collections: [people] }, { ...search, search: "other" }), unknown("mismatch"));
});

test("reject malformed, ambiguous and contradictory capabilities even after a match", () => {
  const [retrieve, admitted] = civil.operations;
  const entries = (...operations) => ({ collections: [{ ...civil, operations }] });
  for (const response of [
    null, {}, { collections: null }, { collections: [civil, null] }, { collections: [civil], extra: true },
    { collections: [civil], operations: [admitted] }, { collections: [civil, civil] },
    { collections: [civil, { ...civil, collectionId: "birth--registrations" }] },
    { collections: [civil, { ...people, registry: "not a URI" }] }, entries(), entries(admitted, null),
    entries(admitted, admitted), entries(admitted, { ...retrieve, view: "different" }),
    entries(admitted, { ...retrieve, selectors: [] }), entries({ ...admitted, family: "write" }),
    entries({ ...admitted, operationId: "lookupPeople" }), entries({ ...admitted, allowed: true }),
    entries({ ...admitted, selectors: ["by-tracking-id", "other"] }), entries({ ...admitted, selectors: [] }),
    entries({ ...admitted, searches: ["by-name"] }), entries({ ...admitted, write: {} }),
  ]) {
    assert.deepEqual(consultationVisibility(response, lookup), unknown("invalid-response"));
  }
});

test("future unrelated read capabilities can coexist but never replace or duplicate the selected operation", () => {
  const future = { ...civil.operations[0], capability: "count", operationId: "countBirthRegistrations" };
  const listing = (...operations) => ({ collections: [{ ...civil, operations }] });
  assert.deepEqual(consultationVisibility(listing(...civil.operations, future), lookup), visible);
  assert.deepEqual(consultationVisibility(listing(future), lookup), unknown("not-listed"));
  assert.deepEqual(consultationVisibility(listing(...civil.operations, { ...future, operationId: lookup.operationId }),
    lookup), unknown("invalid-response"));
});

test("check the whole caller listing up to Adapter's 64 collection limit", () => {
  const collections = [civil];
  for (let i = 1; i <= 64; i++) {
    collections.push({ collectionId: "people-" + i, registry: "urn:example:people",
      operations: [{ ...people.operations[0], operationId: "listPeople" + i }] });
  }
  assert.deepEqual(consultationVisibility({ collections: collections.slice(0, 64) }, lookup), visible);
  assert.deepEqual(consultationVisibility({ collections }, lookup), unknown("invalid-response"));
});

test("mixed read and write listings are valid but a companion reference is not a listed read", () => {
  const create = { family: "write", capability: "create", operationId: "createBirthRegistrations",
    contract: "https://registry.example/write/v2", write: { idempotencyReplayWindow: 86400 } };
  const update = { ...create, capability: "update", operationId: "updateBirthRegistrations",
    write: { ...create.write, companionRead: { operationId: "retrieveBirthRegistrations", view: "birth-summary" } } };
  const mixed = (...operations) => ({ collections: [{ ...civil, operations }], operations: [] });
  assert.deepEqual(consultationVisibility(mixed(create, update, ...civil.operations), lookup), visible);
  assert.deepEqual(consultationVisibility(mixed(update), retrieve), unknown("not-listed"));
  for (const write of [{ ...update, write: create.write }, { ...create, write: update.write },
    { ...create, write: { idempotencyReplayWindow: 0 } }, { ...create, family: "consultation" },
    { ...update, write: { ...update.write, companionRead: { operationId: "retrievePeople", view: "other" } } }]) {
    assert.deepEqual(consultationVisibility(mixed(...civil.operations, write), lookup), unknown("invalid-response"));
  }
});
