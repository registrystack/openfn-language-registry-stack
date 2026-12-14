# Find a service in OpenFn with or without X-Road

A fictional ministry publishes three service descriptions. OpenFn finds
**OpenCRVS birth registration**, **DHIS2 Tracker** and **Health regions**.
Only Health regions is approved for this job. No personal data, patient
records or birth registrations are requested. The first two entries describe
example consultation adapters and do not require a running OpenCRVS or DHIS2.

## Try the job

Use Node 24.11+ on macOS arm64 or glibc Linux x64/arm64. Run these commands
in a fresh checkout of the OpenFn adaptor repository.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run demo:discovery
```

The default run uses a local catalogue fixture, the OpenFn compiler and
runtime, a local HTTP service and a simulated X-Road REST interface. The
same job, `getPublicService();`, reads `GET /v1/regions` directly and then
through the simulator. Expect North (N) and South (S), two provider calls,
`sameResult: true` and `revokedRouteStopped: true`. After revocation a third
attempt must stop at `allowedMethods`. The servers use temporary loopback
ports and close on exit. No Docker stack or sibling checkout is required.

## Use real Registry Discovery

The mixed catalogue needs a Registry Stack build that supports
`profile: dcat-jsonld` (with optional `contracts`) and `profile: dsp-2025-1`
in `origins.yaml`, plus `/v1/catalog`, `/v1/catalog.jsonld`, `/v1/participants`
and `/v1/operations`. Registry Stack 0.59.0 supports the separate Evidence and
Manifest checks only. To use that release, run
`DISCOVERY_LIVE=1 npm run check:discovery` with its `rstack` on PATH.

For the mixed test, use matching binaries from a build of Registry Stack
with the DCAT 3 and OpenAPI catalogue feature. In that repository, after
following its build prerequisites, run the following command.

```sh
cargo build --locked -p registry-discovery -p registry-discoveryctl -p registry-manifest-cli
```

From the OpenFn repository set the absolute directory containing `discovery`,
`discoveryctl` and `registry-manifest`. If using a raw macOS Cargo build,
also set `REGISTRY_CARGO_RUNTIME_LIBRARY_PATH` to its AWS-LC dynamic library
directory under `debug/build/aws-lc-fips-sys-*/out/build/artifacts`. A
packaged build with its own runtime library needs no such setting.

```sh
export DISCOVERY_BIN_DIR=/absolute/path/to/target/debug
npm run demo:discovery -- --live
# Or run from the standalone DCAT 3 JSON-LD fixture without Registry Manifest:
npm run demo:discovery -- --live --independent
```

By default `--live` renders the [ministry publication](fixtures/services.json)
as standard DCAT 3 JSON-LD with `registry-manifest render --artifact-format dcat`,
while `--independent` packages the standalone
[DCAT 3 catalog](fixtures/dcat-catalog.jsonld) and
[OpenAPI contract](fixtures/status.openapi.json) directly without running
`registry-manifest`. Discovery packages it alongside a separate
[Evidence publication](fixtures/publication/README.md). OpenFn lists the
mixed catalogue, checks the publication and contract digests against the
locally prepared bytes, and verifies `GET /v1/regions` before calling the
local provider. The native client resolves
the adult-status requirement and finds one Evidence binding. Expect
`dcatServices: 4` with matching identifiers, endpoints and provenance in the
DCAT export. This checks a connector's metadata input. It supplies no
Dataspace Protocol offers, negotiations or transfers.

### Run the full integration checks

Install the OpenFn CLI outside the checkout or set `OPENFN_CLI` to an existing
executable. Use the same Registry Stack build settings as above.

```sh
cli_dir="$(mktemp -d)"
npm install --prefix "$cli_dir" --ignore-scripts --no-audit --no-fund @openfn/cli@1.40.1
export OPENFN_CLI="$cli_dir/node_modules/.bin/openfn"
npm run check:discovery:live
```

This command requires the live dependencies and includes `openfn metadata`
for all six modes. The ordinary `npm run check`
runs portable checks and reports skips when external tools are absent.
To use an existing directory, save a state file from the
[configuration guide](../../packages/registry-discovery/README.md) and run
`"$OPENFN_CLI" metadata -s state.json -a "$PWD/packages/registry-discovery" --force`.
The CLI and runtime checks do not install the adaptor in Lightning or test
its browser UI.

### Check caller visibility without sending records

The [operations test](operations.test.mjs) runs offline end-to-end OpenFn
checks for independent DCAT 3 services without `participantId` or
`description`, absent `operationId` browsing versus named selection refusal,
publisher claim changes, contract-only digest changes, multi-origin ambiguity,
DSP connector separation and native OpenSPP APIs (`/api/v2/spp`).

With `DISCOVERY_CATALOG_LIVE=1`, it also exercises live Discovery binaries from
both the standalone [DCAT 3 catalog](fixtures/dcat-catalog.jsonld) (without
`registry-manifest`) and Manifest-rendered DCAT 3 JSON-LD paired with
`registry-manifest select-openapi` for OpenSPP (`lookupIndividuals`), OpenCRVS
(`lookupBirthRegistrations`) and DHIS2 (`searchPeopleSummary`). Set
`ADAPTER_EXAMPLES_DIR` below to use all three generated Adapter OpenAPI files
from Registry Stack, including `openspp-consultation/generated/openapi.json`.
With this setting a second live test renders the standalone
`openspp-consultation/manifest.json` as DCAT 3 and checks that only Lookup
appears, although the Adapter also supports Retrieve.

Three local HTTP fixtures simulate the Adapter's caller-visible listing.
No OpenSPP or Odoo instance is needed. The test changes callers and removes
an operation from a fixture's response to simulate revocation. The next
check reports `unknown`. A changed OpenAPI digest stops the check before
provider contact. An installed Adapter uses its configured policy and scopes on
the presented token. Test the actual issuer, renewal and policy rollout in
your deployment.

Run the separate HTTPS and Evidence checks with OpenSSL supporting
`req -addext`, `rstack` 0.59.0 and a clean standalone Evidence example.
Use the earlier build and CLI settings. Point `stack` at the source checkout
used for the builds. To verify a packed installation instead of the workspace
in the runtime and CLI, set `DISCOVERY_ADAPTOR_DIR` to the absolute installed
package directory.

```sh
stack=/absolute/path/to/registry-stack
export DISCOVERY_SCRATCH="$(mktemp -d)"
export ADAPTER_EXAMPLES_DIR="$stack/products/adapter/examples"
export EVIDENCE_EXAMPLE_DIR="$stack/products/evidence/examples/standalone"
npm run check:discovery:live
npm run check:discovery:providers
```

The TLS test trusts a disposable loopback certificate only in its child
process. The Evidence check copies the public example into scratch and uses
`rstack dev` to start and stop an isolated provider and local issuer. It
compares a visible handle with a changed revision without requesting an
assertion. Neither check needs credentials from a live institution.

## Publish another service

You can publish either a hand-authored W3C DCAT 3 JSON-LD catalog (see
[dcat-catalog.jsonld](fixtures/dcat-catalog.jsonld)) or render one from
Registry Manifest:

1. Author a DCAT 3 JSON-LD `dcat:Catalog` directly, or adapt
   [services.json](fixtures/services.json) with the publisher, dataset and
   public service IRI. Describe an actual API you operate. Leave credentials,
   identifiers of individuals and records out of the document. Standard DCAT 3
   services need no `participantId`.
2. If authoring with Registry Manifest, validate with
   `rstack manifest validate services.json --deny-warnings` and render standard
   DCAT 3 JSON-LD with
   `rstack manifest render services.json --artifact-format dcat > dcat.jsonld`.
   Publish those reviewed bytes as public `application/ld+json` over HTTPS.
   To publish a narrowed OpenAPI contract containing only selected operations,
   run `select-openapi` on the reviewed local OpenAPI document:

   ```sh
   "$DISCOVERY_BIN_DIR/registry-manifest" select-openapi \
     "$ADAPTER_EXAMPLES_DIR/opencrvs-consultation/generated/openapi.json" \
     --operation lookupBirthRegistrations > contracts/opencrvs.json
   ```

   Check the method, relative path, operation ID, summary and SHA-256 of the
   reviewed OpenAPI file. The digest covers the whole contract file.
3. Add the approved origin and any reviewed local OpenAPI contracts under
   `origins` in the Discovery project, then rebuild and deploy the directory
   package following its operator guide.

   ```yaml
   ministry:
     catalogUrl: https://health.example.org/dcat.jsonld
     profile: dcat-jsonld
     contracts:
       - url: https://opencrvs.example.org/openapi.json
         contractFile: contracts/opencrvs.json
   ```

4. Browse with `listServices();` before configuring a call. Review the source,
   publisher claim, published digest, contract digest, endpoint and operation
   with the service owner. For a public GET, set `service.openapiDigest` to
   the reviewed OpenAPI digest if Discovery indexes a contract. Listing a
   service grants no rights to invoke it.

## Preview X-Road registration

```sh
node packages/registry-discovery/bin/plan-connector.js pilot/discovery/fixtures/connector-input.json
```

The [input](fixtures/connector-input.json) selects the Evidence definitions
GET from two documented operations. The draft contains only that endpoint.
Review it with the connector operator. No registration, ACL change or call to
Evidence occurs. The X-Road side of both runs remains simulated. A real
installation still needs onboarding, TLS configuration and access review.

If packaging rejects the Manifest profile, check the three binary versions
and `DISCOVERY_BIN_DIR`. If native loading fails, check Node, architecture
and optional npm dependencies. For a digest mismatch, inspect the exact
publication bytes, including the final newline. See the
[adaptor guide](../../packages/registry-discovery/README.md) for refused routes.
