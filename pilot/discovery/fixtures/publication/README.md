# Discovery tutorial fixtures

These synthetic examples come from [Registry Stack v0.59.0](https://github.com/registrystack/registry-stack/tree/v0.59.0/products/discovery)
under the [Apache License 2.0](https://github.com/registrystack/registry-stack/blob/v0.59.0/LICENSE).

- `evidence.jsonld` is an exact copy of `products/discovery/fixtures/descriptions/v1/evidence.jsonld`.
- [The local project](../project/) adapts `products/discovery/tutorial/project/`.
  The adult-status mapping uses the provider's DEU jurisdiction in place of
  `urn:example:jurisdiction` so the native client can select the service
  under the resolved requirement.

Keep the publication byte for byte, including its final newline. Discovery
records its digest. The harness changes ports and adds any optional Manifest
origin only in a temporary project. To update, copy both fixtures from a
single release, preserve the jurisdiction match and check the publication
digest in the live test.
