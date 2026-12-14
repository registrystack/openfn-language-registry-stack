# Changelog

## Unreleased

### Added

- Browse participants by publication and inspect selected OpenAPI operations.
  Use `checkAccess()` with a dedicated OpenFn credential to check a Registry
  Adapter Consultation operation or Evidence definition. Visibility is
  advisory. Missing entries, stale approvals and outages report `unknown`.
  Deploy the matching Discovery reader and rebuild enriched catalogues first.
  The Discovery workspace now also uses the generated TypeScript client
  0.59.0 for Evidence definitions. The signed Evidence adaptor stays on 0.45.
- The Discovery pilot checks caller visibility for OpenSPP's
  `lookupIndividuals` alongside OpenCRVS and DHIS2 using local HTTP fixtures.
- `@openfn/language-registry-discovery` provides metadata, service listings
  and a reviewed public JSON GET through Registry Discovery or X-Road REST.
  Native Evidence discovery uses `@registrystack/client-node` 0.59.0. Mixed
  service listings require Discovery with `/v1/catalog`. The 0.45 pilot stays
  on its existing clients and deployment images.
- `registry-plan-connector` prepares offline X-Road 8 REST registration
  drafts from Manifest and OpenAPI. The local comparison includes synthetic
  OpenCRVS and DHIS2 service descriptions and an X-Road HTTP simulator.
- The event bridge accepts `BREG_BIND_HOST=127.0.0.1` for host-local receivers.
  Its existing `0.0.0.0` default remains unchanged.
- `@openfn/language-registry-casework` wraps the native Casework client for
  requester review requests and results, source inboxes and task grants.
- The BREG adaptor selects native Actions and Proposal Get authority for
  `startProposal`, `getProposal`, and replay-safe `submitProposal` operations.
- The generated pilot restores a correction workflow using native Proposals,
  Casework review, and a separate manual Apply step.

### Changed

- **Breaking (Discovery adaptor):** Align `@openfn/language-registry-discovery`
  and `pilot/discovery` with standard W3C DCAT 3 JSON-LD (`profile: dcat-jsonld`
  with local OpenAPI `contracts`) and DSP 2025-1 (`profile: dsp-2025-1`) instead
  of the pilot `registry-manifest-catalog/v1` origin format.
  - `participantId` is no longer required on `discovery` or `consultation`
    service approvals, `DataServiceRecord` entries or `ParticipantRecord`
    entries. Ordinary DCAT 3 services carry optional `publisher`, `publisherId`,
    `description` and `servesDatasets` instead, and `participantId` is reserved
    for explicit DSP 2025-1 identities. Filtering by `participantId` never
    matches records where `participantId` is absent.
  - `discovery` and `consultation` approvals now pin exact equality (including
    absence) on `publisher`, `publisherId` and `participantId`, so adding,
    removing or changing a publisher claim invalidates approval and requires
    explicit review. `discovery` also accepts optional `recordId`, and
    `consultation` accepts optional `operation.contractUrl`.
  - For public GETs with an indexed contract, set `service.openapiDigest` to
    the SHA-256 digest of the reviewed OpenAPI bytes. Each call rechecks the
    digest and exact GET path. Omit the digest for services without a contract.
  - `/v1/participants` records require `sourceKind` (`"dcat"` or `"dsp"`),
    accept optional `datasetCount`, and keep distinct origins with identical
    publisher claims separate in `listParticipants` and `metadata`.
  - `/v1/operations` requires `contractUrl` whenever `openapiDigest` is present,
    and allows omitted `operationId` when browsing via `listOperations`. Named
    selection (`checkAccess` in `consultation` mode and `namedOperation`)
    refuses operations without an explicit `operationId` without inventing one.
  - DSP 2025-1 connectors (`serviceKind: "dsp-connector"`, `conformsTo`
    including `"https://w3id.org/dspace/2025/1"`) are visible and
    distinguishable in catalog browse results and explicitly refused for
    ordinary API selection (`getPublicService`, `listOperations`, `checkAccess`).
  - Native REST APIs (such as OpenSPP's `/api/v2/spp` routes) browse cleanly as
    ordinary `data-service` entries and are never accepted by Registry Adapter
    Consultation mode.
- Workspace checks require Node 24.11 or later to match the native clients.
  Deploy the Registry Discovery catalogue feature before enabling mixed
  discovery. X-Road REST support is experimental and tested with local HTTP
  fixtures and upstream protocol examples.
- The Evidence, BREG and Casework adaptors pin the published
  `@registrystack/client` 0.45.0. Configuration uses `attemptTimeoutMilliseconds`
  and `maximumResponseBytes`; the client's error kinds are kebab-case, and the
  adaptors' safe validation reasons follow them.
- Casework uses the review task routes: `listCaseworkReviewTasks`,
  `getCaseworkReviewTask`, `previewCaseworkTaskTemplates`,
  `listCaseworkTaskGrants`, `approveCaseworkTaskGrant`,
  `revokeCaseworkTaskGrant` and `caseworkTaskGrantStatus`. Inputs name a
  `taskId` instead of an `itemId`.
- BREG reads record types (`recordTypes`, `recordTypeIdentifier`); `getEntitySchema`
  is now `getRecordSchema` and takes `recordTypeIdentifier`. Failures report
  `refusalCode` and `reasonCode` in place of `planRefusal`.
- Evidence profile files use the `EvidenceClientProfile` envelope, expected
  output forms are mappings such as `{ type: "boolean" }`, and the progressive
  request names its requirement as `handle`.
- The event bridge's explicit `hook-envelope-v1` mode validates canonical
  0.45 events with `recordType` and returns the native notification acknowledgement
  after durable OpenFn acceptance. Legacy `entity` projections remain accepted.
- The container pilot pins Registry Stack 0.45.0 runtimes and tools in a fresh
  isolated project, while leaving the previous 0.38 pilot untouched.

### Removed

- Removed the Relay adaptor (`@openfn/language-registry-relay`): the 0.45 client
  has no Relay namespace.
- Removed the Casework adaptor operations `listCaseworkWorkItems` and
  `getCaseworkWorkItem`; the review task operations replace them.
- Removed the BREG operations `createChangeRequest` and `executeLifecycleAction`,
  and the `jobs/create-and-submit.js` example. The 0.45 client replaces the
  change-request lifecycle with metadata-declared Actions and Proposals.

## 0.1.0 Beta

First self-hosted Evidence and BREG agricultural-holdings pilot.

- Separate OpenFn adaptors use the maintained Registry Stack 0.27.0 client.
- Registration uses explicit idempotency. Corrections follow governed change
  requests with separate reviewer approval and manual application.
- Committed events pass through an authenticated bridge, request verified signed
  registration evidence, and produce atomic, deduplicated destination updates.
- Pinned upstream Lightning and worker packaging, Compose setup, repeatable
  workflow provisioning, and operator recovery commands are included.
- Linux acceptance covers fresh installation, the complete workflow journey,
  restart recovery, failed delivery, failed workflow steps and queued work.

### Release scope

This is a source release for supervised synthetic pilots. Setup builds the
containers locally from the committed dependency locks and pinned images.
The worker requires Linux amd64; native adaptor imports also support Linux
arm64. The assertion confirms registration only, without disclosing the holding
name or establishing ownership or programme eligibility.

Relay, legacy Notary, hosted OpenFn, wallet issuance, npm publication and OpenFn
catalogue acceptance are outside this beta. Root dependency overrides apply to
the locked source deployment and do not accompany independently installed npm
packages.

Stop/start preserves data; reset is a separate explicit destructive operation.
See the [operator guide](README.md) for private inputs, retention and recovery.
