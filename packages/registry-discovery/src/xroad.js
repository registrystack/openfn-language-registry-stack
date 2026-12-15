// X-Road REST protocol §4.8. Configuration uses raw identifier components.
// Encode them separately so punctuation cannot change the request target.
export function validCode(value) {
  return typeof value === 'string' && /^[A-Za-z0-9'()+,.=?-]+$/.test(value) &&
    value !== '.' && value !== '..';
}

export function identifier(value, name) {
  const parts = typeof value === 'string' ? value.split('/') : [];
  if (parts.length !== 4 || !parts.every(validCode)) {
    throw new Error(`Use instance/memberClass/memberCode/subsystemCode for X-Road ${name}`);
  }
  return parts.map(encodeURIComponent).join('/');
}

function matches(id, provider) {
  return id.xroad_instance === provider[0] && id.member_class === provider[1] &&
    id.member_code === provider[2] && id.subsystem_code === provider[3];
}

function validPath(path) {
  if (path === '**') return true;
  // Browsing also accepts URI path punctuation. Only the stricter literal
  // path from the local service configuration can be sent to the connector.
  return typeof path === 'string' && /^\/[A-Za-z0-9._~!$&'()*+,;=:@/-]*$/.test(path) &&
    !path.includes('//') && !path.split('/').some(part => part === '.' || part === '..');
}

function services(response, provider, name) {
  if (!Array.isArray(response?.service)) throw new Error(`Expected a service array from X-Road ${name}`);
  const result = new Map();
  for (const entry of response.service) {
    if (entry?.object_type !== 'SERVICE' || !matches(entry, provider) ||
        !validCode(entry.service_code) || entry.service_version != null ||
        !['REST', 'OPENAPI'].includes(entry.service_type) || !Array.isArray(entry.endpoint_list)) {
      throw new Error(`Expected an unversioned REST or OPENAPI service for the selected subsystem in X-Road ${name}`);
    }
    if (result.has(entry.service_code)) throw new Error(`Duplicate service code in X-Road ${name}`);
    const endpoints = new Map();
    for (const endpoint of entry.endpoint_list) {
      const { method, path } = endpoint ?? {};
      if (typeof method !== 'string' || !/^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS|TRACE|\*)$/.test(method) ||
          !validPath(path)) {
        throw new Error(`Invalid endpoint method or path in X-Road ${name}`);
      }
      const key = method + ' ' + path;
      if (endpoints.has(key)) throw new Error(`Duplicate endpoint in X-Road ${name}`);
      endpoints.set(key, { method, path, allowed: false });
    }
    result.set(entry.service_code, { serviceType: entry.service_type, endpoints });
  }
  return result;
}

export async function listXRoad({ clientId, subsystem }, read) {
  const headers = { 'X-Road-Client': identifier(clientId, 'clientId') };
  const prefix = '/r1/' + identifier(subsystem, 'subsystem');
  const provider = subsystem.split('/');
  if (clientId.split('/')[0] !== provider[0]) throw new Error('Select an X-Road subsystem in the client instance');
  const clients = await read('/listClients', { headers });
  if (!Array.isArray(clients?.member) ||
      clients.member.filter(entry => entry?.id?.object_type === 'SUBSYSTEM' && matches(entry.id, provider)).length !== 1) {
    throw new Error('Expected exactly one matching X-Road subsystem in listClients');
  }

  const listed = services(await read(prefix + '/listMethods', { headers }), provider, 'listMethods');
  const permissions = services(await read(prefix + '/allowedMethods', { headers }), provider, 'allowedMethods');
  for (const [code, permission] of permissions) {
    const service = listed.get(code);
    if (service?.serviceType !== permission.serviceType) {
      throw new Error('X-Road allowedMethods service differs from listMethods. Refresh the listing.');
    }
    for (const key of permission.endpoints.keys()) {
      const endpoint = service.endpoints.get(key);
      if (!endpoint) throw new Error('X-Road allowedMethods endpoint differs from listMethods. Refresh the listing.');
      // Keep patterns visible without interpreting them as concrete grants.
      endpoint.allowed = !key.includes('*');
    }
  }
  return Array.from(listed, ([serviceCode, { serviceType, endpoints }]) =>
    ({ serviceCode, serviceType, endpoints: [...endpoints.values()] }));
}
