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
`registry-manifest-catalog/v1` in `origins.yaml`, `/v1/catalog` and
`/v1/catalog.jsonld`. Registry Stack 0.59.0 supports the separate Evidence
and Manifest checks only. To use that release, run
`DISCOVERY_LIVE=1 npm run check:discovery` with its `rstack` on PATH.

For the mixed test, use matching binaries from a build of Registry Stack
with the catalogue feature. In that repository, after following its build
prerequisites, run the following command.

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
```

Manifest renders the [ministry publication](fixtures/services.json) with the
local region service address. Discovery packages it alongside a separate
[Evidence publication](fixtures/publication/README.md). OpenFn lists the
mixed catalogue, checks the selected service against the independently
prepared publication, and calls the local provider. The native client resolves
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

This command requires the live dependencies and runs every Discovery test,
including `openfn metadata` for all three modes. The ordinary `npm run check`
runs portable checks and reports skips when external tools are absent.
To use an existing directory, save a state file from the
[configuration guide](../../packages/registry-discovery/README.md) and run
`"$OPENFN_CLI" metadata -s state.json -a "$PWD/packages/registry-discovery" --force`.
The CLI and runtime checks do not install the adaptor in Lightning or test
its browser UI.

## Publish another service

1. Adapt [services.json](fixtures/services.json) with the publisher, participant,
   dataset and public service IRI. Describe an actual API you operate. Leave
   credentials, identifiers of individuals and records out of the document.
2. Validate with `rstack manifest validate services.json --deny-warnings` and
   render with `rstack manifest render services.json --artifact-format catalog > catalog.json`.
   Publish those reviewed bytes as public JSON over HTTPS.
3. Add the approved source under `origins` in the Discovery project, then
   rebuild and deploy the directory package following its operator guide.

   ```yaml
   ministry:
     catalogUrl: https://health.example.org/catalog.json
     profile: registry-manifest-catalog/v1
   ```

4. Browse with `listServices();` before configuring a call. Review the source,
   participant, published digest, endpoint and operation with the service
   owner. Listing a service grants no rights to invoke it.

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
