# Registry Discovery for OpenFn

Use `@openfn/language-registry-discovery` to browse a public catalogue or an
X-Road REST directory. An implementer can review a service once, configure
the approved route in OpenFn, and keep the same job when changing directories.
Discovery supplies descriptions. Each provider still controls access.

Use Node 24.11 or later on macOS arm64 or glibc Linux arm64/x64. Install from
the workspace or a locally packed tarball. This beta adaptor is separate from
the pinned Lightning container pilot. The [configuration schema](configuration-schema.json)
documents the three choices for `state.configuration`. The runtime also checks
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
which is unavailable in Registry Stack 0.59. A public Manifest service can be
listed even when its provider requires separate authentication. For example,
a ministry can publish descriptions of OpenCRVS and DHIS2 consultation APIs.
Use the provider's own adaptor, authorization and data handling rules to
access restricted records.

## Read a public JSON resource

Check a selected `data-service` against the approved origin and the provider's
API documentation. Verify the SHA-256 digest of the actual published
`catalog.json` bytes independently. Put the reviewed values in the connection,
never in data supplied to the job. Replace the illustrative digest below.

```json
{
  "mode": "discovery",
  "baseUrl": "https://directory.example.org",
  "service": {
    "serviceId": "https://health.example.org/services/regions",
    "participantId": "https://health.example.org/ministry",
    "originId": "ministry",
    "originUrl": "https://health.example.org/catalog.json",
    "originContentDigest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "endpointUrl": "https://regions.example.org",
    "path": "/v1/regions"
  }
}
```

Run the following job. It replaces `state.data` with the JSON response.

```js
getPublicService();
```

Each run queries the current catalogue by service IRI. Exactly one record for
that origin and service must match all six reviewed fields. A change anywhere
in the publication can change its digest. Check the publication and update
the connection only after review. A fresh query sees the directory's current
package, which may predate a publisher change. The operator must refresh it.
The request uses only the configured endpoint and literal path.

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

## Prepare an X-Road 8 Connector draft offline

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
