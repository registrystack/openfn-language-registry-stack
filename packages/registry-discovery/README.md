# Registry Discovery for OpenFn

Use `@openfn/language-registry-discovery` to browse a public catalogue or try
experimental X-Road REST discovery. An implementer can review a service once, configure
the approved route in OpenFn, and keep the same job when changing directories.
Discovery supplies descriptions. Each provider still controls access.

Use Node 24.11 or later on macOS arm64 or glibc Linux arm64/x64. Install from
the workspace or a locally packed tarball. This beta adaptor is separate from
the pinned Lightning container pilot. The [configuration schema](configuration-schema.json)
documents the six choices for `state.configuration`. The runtime also checks
canonical URLs, matching instances and live responses.

## Find a service

Start with a read-only directory configuration. Here is a complete OpenFn
state file for an operator who already runs Registry Discovery.

```json
{
  "configuration": {
    "mode": "discovery",
    "baseUrl": "https://directory.example.org"
  },
  "data": {}
}
```

Use `metadata(configuration)` through OpenFn's metadata command to browse names
and profiles. Run this job to put current records, including origin and
endpoint details, in `state.data`.

```js
listServices();
```

Neither operation follows provider URLs or downloads OpenAPI documents.
`discovery` reads `GET /v1/catalog`. It requires the mixed catalogue feature,
which is unavailable in Registry Stack 0.59. Standard DCAT 3 JSON-LD origins
publish ordinary `data-service` descriptions without a proprietary envelope or
mandatory `participantId`. DSP 2025-1 origins appear in browse listings as
`dsp-connector` entries with the Dataspace Protocol profile and cannot be
selected as ordinary REST APIs. A public service can be listed even when its
provider requires separate authentication. For example, a ministry can publish
descriptions of OpenCRVS, DHIS2 or OpenSPP APIs. Use the provider's own
adaptor, authorization and data handling rules to access restricted records.

### Browse institutions and inspect a service

Use this connection to group the editor tree by publication origin. Omit
`filters` for the complete directory. Standard DCAT 3 origins group by origin
and publisher claim without requiring a `participantId`. Only DSP 2025-1
origins carry an explicit `participantId`, and filtering by `participantId`
never matches records where `participantId` is absent. Two origins carrying
identical publisher claims remain separate, and an origin can have zero
services. When a service names another publisher, the editor shows that
claim beside the service title. The publisher may differ from the API operator.

```json
{
  "mode": "participants",
  "baseUrl": "https://directory.example.org",
  "filters": { "originId": "ministry" }
}
```

Use one of these operations per step. A participants connection can supply
default filters. Explicit job filters replace the defaults. Filters intersect
and match exactly. They narrow the public listing and confer no authority.

```js
listParticipants();
```

```js
listServices({ originId: "ministry" });
```

```js
listOperations({ recordId: state.data.recordId });
```

Pass the selected record ID as a string. The last step returns `record`,
`operations`, and for a selected OpenAPI contract both `openapiDigest` and
`contractUrl`. Operations from OpenAPI documents may omit `operationId` when
browsing by `method` and `path`. Named selection in `consultation` mode still
requires an explicit `operationId` and never invents one. The participant tree
uses two requests regardless of the number of services. Operation details load
only on selection. The adaptor retries one inconsistent pair of directory
reads. Repeated drift stops the lookup. A known service without published
operations returns an empty list. An unknown ID, a `dsp-connector` record or
an unsupported directory route fails the lookup. Ask the operator to update
Discovery and rebuild older packages to include publishers with zero services.

## Check what one provider connection can see

Use a dedicated OpenFn credential and run this explicit job.

```js
checkAccess();
```

Only `state.data.status` and `state.data.reason` describe the result. A
`visible` result means one matching entry appeared on this call. It cannot
guarantee that a request involving a particular person, record, consent or
purpose will succeed. An `unknown` result establishes neither permission
nor denial. The provider authorizes each actual request. Do not use these
results as an authorization gate. They can change between calls.

Store the bearer token in the OpenFn credential. Replace the placeholders
below there. Never put a real token in job source, input data, catalogue
documents or an example file. The adaptor reads the configured token for
each check. The operator must renew expired tokens through the credential
manager. There is no automatic renewal. Access checks use HTTPS, refuse
redirects and require a private `Cache-Control: no-store` response. Use
loopback development mode only with disposable test credentials. The editor
returns an empty tree for either private mode. It never calls the provider.

### Registry Adapter Consultation

`baseUrl` is the public Discovery URL. Review the provider address independently
and pin it in `service.endpointUrl`, including the `/govstack/registries`
mount. Review the exact bytes of both the publication and the local OpenAPI
document. Copy the selected operation and check the collection, registry,
view, versioned contract and named input against the provider's configuration.

```json
{
  "mode": "consultation",
  "baseUrl": "https://directory.example.org",
  "token": "REPLACE_IN_OPENFN",
  "service": {
    "recordId": "urn:example:record:birth",
    "serviceId": "https://health.example.org/services/opencrvs",
    "publisher": "Ministry of Health",
    "publisherId": "https://health.example.org/ministry",
    "originId": "ministry",
    "originUrl": "https://health.example.org/dcat.jsonld",
    "originContentDigest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "endpointUrl": "https://opencrvs.example.org/govstack/registries"
  },
  "operation": {
    "contractUrl": "https://opencrvs.example.org/openapi.json",
    "openapiDigest": "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    "operationId": "lookupBirthRegistrations",
    "method": "POST",
    "path": "/v1/collections/birth-registrations/lookup",
    "collectionId": "birth-registrations",
    "registry": "https://registry.example/registries/civil",
    "contract": "https://registry.example/contracts/1.0.0-draft/openapi.yaml",
    "capability": "lookup",
    "view": "birth-summary",
    "selector": "by-tracking-id"
  }
}
```

The adaptor first rechecks the public record, publisher claim and operation.
`publisher`, `publisherId` and `participantId` are optional pins, and exact
equality including absence is enforced so an added, removed or changed claim
forces explicit reapproval. A change to the approved publication, its OpenAPI
contract digest or its pinned `contractUrl` returns `unknown` with reason
`stale` before contacting the provider. A withdrawn record or a `dsp-connector`
entry returns `unknown` with reason `directory` before contacting the provider.
Changes to other publications do not affect this check. Only the configured
Adapter receives the credential, on `GET /v1/capabilities` relative to its
`/govstack/registries` mount. Native REST APIs such as OpenSPP's
`/api/v2/spp/...` routes stay ordinary browsable `data-service` entries and
cannot use Adapter Consultation mode. Registry Adapter journals this check. Its
policy must be loaded and the presented token must carry the current scopes.
The example never submits the lookup POST. Supported reads are `lookup` with a
selector, `search` with a named search, and `list` or `retrieve` without either.
For DHIS2 the example search uses collection `people-summary`, operation
`searchPeopleSummary`, view `person-summary` and search `by-org-unit`.
For OpenSPP's Consultation adapter the example uses registry
`https://registry.example/registries/social`, collection `individuals`,
capability `lookup`, view `individual-status` and selector `by-external-id`.
Pin `lookupIndividuals` to `POST /v1/collections/individuals/lookup` and review
the OpenSPP service and both digests separately. The visibility check needs no
external ID.

The matcher follows Registry Adapter's current provider rules, including
a single named input for lookup or search and one view per collection.
The contract URL is compared as an identifier and never fetched. Adapter
reports its versioned contract identifier. It cannot attest to a running
server's OpenAPI bytes. Update the contract identifier when the API changes.

### Evidence definitions

This credential points directly to the approved Evidence provider. Use the
reviewed values for a single definition. This check is independent of public
Discovery. The generated `@registrystack/client` 0.59.0 client calls only
`GET /v1/evidence-definitions`. No assertion or subject identifier is needed.

```json
{
  "mode": "evidence-definition",
  "baseUrl": "https://evidence.example.org",
  "token": "REPLACE_IN_OPENFN",
  "definition": {
    "audience": "urn:example:audience:standalone-app",
    "issuedBy": "urn:example:issuer",
    "providedBy": "urn:example:provider",
    "handle": "adult-status",
    "requirement": "urn:example:requirement:adult-status:v1",
    "purpose": "age-check",
    "evidenceType": "urn:example:evidence-type:adult-status",
    "configurationRevision": "sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"
  }
}
```

### Resolve an unknown result

| Reason | What to check |
| --- | --- |
| `directory` | Verify the directory version, record ID, TLS, response bounds and package consistency. |
| `stale` | Compare the published source, endpoint, digest and operation with the local approval. |
| `authentication` | The provider returned 401 or 403. Check the credential, audience and scope with its owner. |
| `unsupported` | Check whether this deployment serves the required metadata route. |
| `unavailable` | Retry after a timeout, rate limit, outage or provider journal availability issue. |
| `invalid-response` | Check response format, cache policy, version and duplicate entries. |
| `not-listed` | Ask the provider whether the selected entry is visible to this requester. |
| `mismatch` | Review the provider's current identity and contract or definition revision. |

A malformed local configuration fails the job before the provider check.
The four public modes accept no bearer token. For a catalogue above the 4 MiB
client limit use the participant filters to reduce the listing. Do not
silently substitute an incomplete result.

## Read a public JSON resource

Check a selected `data-service` against the approved origin and the provider's
API documentation. Verify the SHA-256 digest of the actual published DCAT 3
JSON-LD bytes independently. Use `listOperations({ recordId })` to see whether
Discovery has indexed an OpenAPI contract for this service. If it has, verify
the SHA-256 digest of the exact reviewed contract bytes and set
`service.openapiDigest`. Omit that field when no contract is indexed, even
if the catalogue links a description. Put the reviewed values in the connection,
never in data supplied to the job. Replace the illustrative digests below. Omit
`publisher`, `publisherId` or `participantId` when the reviewed catalog record
omits them.

```json
{
  "mode": "discovery",
  "baseUrl": "https://directory.example.org",
  "service": {
    "serviceId": "https://health.example.org/services/regions",
    "publisher": "Ministry of Health",
    "publisherId": "https://health.example.org/ministry",
    "originId": "ministry",
    "originUrl": "https://health.example.org/dcat.jsonld",
    "originContentDigest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "openapiDigest": "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    "endpointUrl": "https://regions.example.org",
    "path": "/v1/regions"
  }
}
```

Run the following job. It replaces `state.data` with the JSON response.

```js
getPublicService();
```

Each run queries the current catalogue by service IRI for ordinary
`data-service` entries. Exactly one record for that `originId` and `serviceId`
must match every reviewed field, including exact publisher claims (and their
absence when omitted). The adaptor refuses DSP connectors, including entries
that declare the DSP 2025-1 profile under an ordinary service kind.
For a linked description, each run also checks the current operations.
An indexed contract must match the approved digest and list the exact GET
path. A template cannot stand in for a literal path. Adding, replacing or
withdrawing a contract stops the call until you review the change and update
the connection. A fresh query sees the directory's
current package, which may predate a publisher change. The operator must
refresh it. The request uses only the configured `endpointUrl` and literal
`path`, verified to stay within the approved origin and path prefix.

### Try X-Road for the same job

This mode is experimental. It follows the X-Road 8.0.0 beta 2
[REST metadata protocol](https://github.com/nordic-institute/X-Road/blob/9c2dd50cc37859173b3ded83553cd665ee1e5038/doc/Protocols/pr-mrest_x-road_service_metadata_protocol_for_rest.md)
and [client listing](https://github.com/nordic-institute/X-Road/blob/9c2dd50cc37859173b3ded83553cd665ee1e5038/doc/Protocols/pr-meta_x-road_service_metadata_protocol.md).
The included tests simulate the HTTP interface. Verify it with your operator
before relying on an installed Connector.

Use the client-side X-Road REST address as `baseUrl`. Configure raw, slash-separated
identifiers for the caller and provider in the same instance. Omit `service`
to browse only.

```json
{
  "mode": "xroad",
  "baseUrl": "https://connector.example.org",
  "clientId": "DEV/GOV/456/OpenFn",
  "subsystem": "DEV/GOV/123/Health",
  "service": { "serviceCode": "regions", "path": "/v1/regions" }
}
```

The adaptor sends `X-Road-Client`, checks `/listClients`, then compares
`listMethods` and `allowedMethods` under `/r1/{subsystem}`. Only unversioned
REST and OPENAPI services with endpoint lists are supported. A GET needs
the same literal method and path in both responses on every run. A wildcard
row alone is insufficient. X-Road may report an exact endpoint because of
a broader grant. Audit the actual ACL separately. The request goes to
`/r1/{subsystem}/{serviceCode}/v1/regions` on the same connector. There is no
automatic switch to a direct request if X-Road refuses.

Use HTTPS. Only `development: true` permits loopback HTTP for local tests.
Public GETs and the two directory modes above use a 10-second per-request
timeout and accept HTTP 200 with up to 4 MiB of UTF-8 application/json.
Redirects, query parameters, templates, arbitrary headers, tokens and client
certificate settings are unsupported. The caller identifier alone cannot
authenticate a client. Deployments requiring the adaptor to present mTLS
credentials need a separate integration.

## Find Evidence using the native client

```json
{
  "mode": "evidence",
  "baseUrl": "https://directory.example.org",
  "requirementId": "urn:example:requirement:adult-status",
  "jurisdiction": "https://publications.europa.eu/resource/authority/territory/DEU"
}
```

Use `listServices();` or metadata. The native `@registrystack/client-node`
0.59.0 client queries `/v1/services`. With a requirement it first calls
`/v1/evidence-types/resolve`. A jurisdiction requires a requirement. No
alternatives yields an empty list. If several alternatives exist, review the
mapping with its owner. Each returned binding must cover every required type.
These are descriptions only. Requesting and verifying signed Evidence remains
a separate, authenticated operation.

## Prepare an X-Road 8 beta 2 Connector draft offline

Run `registry-plan-connector public-input.json` or import `planRegistration`
from `@openfn/language-registry-discovery/connector`. Provide a validated
public `ManifestMetadata` v1 or rendered `registry-manifest-catalog/v1` as
`manifest`, local OpenAPI 3.0 or 3.1 JSON as `openapi`, the Manifest
`dataServiceId`, a colon-separated admin `subsystem` such as
`DEV:GOV:123:Health`, a `serviceCode` and an explicit list of `operationIds`.
Use absolute service IRIs, a canonical HTTPS endpoint and concrete paths.
Resolve path references locally. For a base path prefix, declare one matching
OpenAPI server. Check that the document describes the selected API.

The preview prints proposed REST registration and endpoint requests based on
the [beta 2 admin API](https://github.com/nordic-institute/X-Road/blob/9c2dd50cc37859173b3ded83553cd665ee1e5038/src/security-server/openapi-model/src/main/resources/META-INF/openapi-definition.yaml).
`disabled: true` is a review instruction outside the request body. No live
registration was tested. The tool never contacts the admin API, creates a
subsystem, grants access or enables a service. Verify identifiers, reserved
codes, the backend URL, disabled state and permissions on the target installation.
The [beta 2 REST registration code](https://github.com/nordic-institute/X-Road/blob/9c2dd50cc37859173b3ded83553cd665ee1e5038/src/security-server/admin-service/application/src/main/java/org/niis/xroad/securityserver/restapi/service/ServiceDescriptionService.java#L501-L542)
creates a wildcard endpoint. Leave it ungranted. Importing the entire
OpenAPI document could include operations outside the selection.

If the directory returns 404, check the mode and installed version. For
missing X-Road routes, compare both method lists with the provider and check
the caller subsystem. For refused responses check TLS, the configured base
path, content type, response size and the provider's access policy.
