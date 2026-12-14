// Exclude well-known metadata and monitoring codes. Check the operator's
// reserved codes separately before using the draft.
const reservedCodes = new Set([
  "listClients", "listMethods", "allowedMethods", "getWsdl", "getOpenAPI",
  "getSecurityServerMetrics", "getSecurityServerOperationalData", "getSecurityServerHealthData",
]);
const methods = ["get", "head", "post", "put", "patch", "delete", "options", "trace"];
// Subset of PR-REST §4.8 that needs no escaping in the admin API. In
// particular, ServiceIdConverter parses a dot as a service version.
const code = /^[A-Za-z0-9-]{1,255}$/;
const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);
const isCode = value => typeof value === "string" && code.test(value);

function isExpandedIri(value) {
  if (typeof value !== "string" || /[\s\u0000-\u001f\u007f\\@]/.test(value)) return false;
  if (/^(urn|did):[A-Za-z0-9-]+:.+/.test(value)) return true;
  return /^https?:\/\/[^/]/.test(value) && URL.canParse(value);
}

function literalPath(path) {
  // X-Road PathGlob treats * and ** as patterns. Never turn an OpenAPI
  // template into a glob or normalize a path on the reviewer's behalf.
  return path.startsWith("/") && path.slice(1).split("/").every(part =>
    /^[A-Za-z0-9._~-]+$/.test(part) && part !== "." && part !== ".."
  );
}

function serviceBase(url) {
  if (typeof url !== "string" || url.length > 255 || !url.startsWith("https://") || !URL.canParse(url)) {
    throw new Error("Supply an HTTPS endpointUrl of at most 255 characters");
  }
  const { origin, hostname, port, pathname } = new URL(url);
  // Match the admin API's FormatUtils host labels. Node also accepts
  // underscores, IPv6 addresses and other hosts X-Road will refuse.
  const hostOK = hostname.split(".").every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label));
  const prefix = pathname.replace(/\/$/, "");
  const base = origin + prefix;
  if (!hostOK || port === "0" || (url !== base && url !== base + "/") || (prefix && !literalPath(prefix))) {
    throw new Error("Use a canonical HTTPS endpointUrl with a literal path and no credentials, query or fragment");
  }
  return { base, prefix };
}

// Consume the fields needed from an already validated public Manifest or
// its rendered catalog. Only Registry Manifest can expand its vocabularies.
function selectService(manifest, dataServiceId) {
  const source = manifest?.apiVersion === "id.registrystack.org/formats/manifest/metadata/v1"
    && manifest.kind === "ManifestMetadata" && !("data_services" in manifest);
  const catalog = manifest?.schema_version === "registry-manifest-catalog/v1" && !("dataServices" in manifest);
  const entries = source ? manifest.dataServices : catalog ? manifest.data_services : undefined;
  if (!Array.isArray(entries)) {
    throw new Error("Use a validated v1 ManifestMetadata document or its rendered registry-manifest-catalog/v1");
  }
  const matches = entries.filter(entry => entry?.id === dataServiceId);
  if (typeof dataServiceId !== "string" || !/^[a-z][a-z0-9_-]*$/.test(dataServiceId) || matches.length !== 1) {
    throw new Error("Select exactly one Manifest data service by dataServiceId");
  }
  const [service] = matches;
  if (!isExpandedIri(service.iri)) {
    throw new Error("Provide an absolute data service IRI or render the Manifest with --artifact-format catalog");
  }
  if (entries.some(other => other !== service && other?.iri === service.iri)) {
    throw new Error("Use a unique IRI for the selected data service");
  }
  const url = source ? service.endpointUrl : service.endpoint_url;
  return { url, iri: service.iri, ...serviceBase(url) };
}

function approvedRoutes(openapi, operationIds, service) {
  if (typeof openapi?.openapi !== "string" || !/^3\.[01]\.\d+$/.test(openapi.openapi) || !isObject(openapi.paths)) {
    throw new Error("Supply an OpenAPI 3.0 or 3.1 document with paths");
  }
  if (!Array.isArray(operationIds) || !operationIds.length || new Set(operationIds).size !== operationIds.length
      || !operationIds.every(id => typeof id === "string" && id.length && !/[\s\u0000-\u001f\u007f]/.test(id))) {
    throw new Error("List distinct approved operationIds");
  }
  const routes = new Map(operationIds.map(id => [id, null]));
  for (const [path, item] of Object.entries(openapi.paths)) {
    if (path.startsWith("x-")) continue;
    if (!isObject(item) || "$ref" in item) {
      throw new Error("Supply concrete OpenAPI path items with references resolved locally");
    }
    for (const method of methods) {
      const operation = item[method];
      const id = operation?.operationId;
      if (!routes.has(id)) continue;
      if (routes.get(id)) throw new Error("An approved operationId matches multiple OpenAPI operations");
      if (!literalPath(path)) throw new Error("Select a literal OpenAPI path without templates, globs or dot segments");
      const serverOwner = [operation, item, openapi].find(scope => "servers" in scope);
      if (serverOwner || service.prefix) {
        const servers = serverOwner?.servers;
        if (!Array.isArray(servers) || servers.length !== 1 || servers[0]?.url !== service.url) {
          throw new Error("Declare one OpenAPI server matching endpointUrl, including any prefix");
        }
      }
      routes.set(id, { method: method.toUpperCase(), path });
    }
  }
  if ([...routes.values()].includes(null)) throw new Error("Each approved operationId must exist in OpenAPI paths");
  return routes;
}

/** Preview an unversioned REST registration without fetching a document or applying changes. */
export function planRegistration(input) {
  if (!isObject(input)) throw new Error("Supply a connector plan input object");
  const { manifest, openapi, dataServiceId, subsystem, serviceCode, operationIds } = input;
  const service = selectService(manifest, dataServiceId);
  const parts = typeof subsystem === "string" ? subsystem.split(":") : [];
  if (parts.length !== 4 || !parts.every(isCode)) {
    throw new Error("Use subsystem in instance:memberClass:memberCode:subsystem form with letters, numbers and hyphens");
  }
  if (!isCode(serviceCode) || reservedCodes.has(serviceCode)) {
    throw new Error("Choose an unreserved, unversioned serviceCode using letters, numbers or hyphens");
  }
  const routes = approvedRoutes(openapi, operationIds, service);
  const proposedAssetId = `${subsystem}:${serviceCode}`;
  return {
    reviewOnly: true,
    disabled: true,
    dataServiceId,
    dataServiceIri: service.iri,
    subsystem,
    serviceCode,
    proposedAssetId,
    warning: "X-Road creates a wildcard endpoint (* **). Keep it ungranted. Listed endpoints alone do not restrict access.",
    // The disabled flag is a review instruction, outside ServiceDescriptionAdd.
    // Use REST to avoid importing unapproved OpenAPI operations.
    registration: {
      method: "POST",
      path: `/api/v1/clients/${subsystem}/service-descriptions`,
      body: { type: "REST", url: service.url, rest_service_code: serviceCode, ignore_warnings: false },
    },
    endpoints: operationIds.toSorted().map(operationId => {
      const route = routes.get(operationId);
      return {
        operationId,
        // DefaultRestServiceHandlerImpl appends the request path to the
        // service address, preserving the service's own path prefix.
        backendUrl: service.base + route.path,
        method: "POST",
        path: `/api/v1/services/${proposedAssetId}/endpoints`,
        body: { service_code: serviceCode, ...route },
      };
    }),
  };
}
