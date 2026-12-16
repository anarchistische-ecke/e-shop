export async function requestActiveMediaReference(env, path, body) {
  const baseUrl = env?.STOREFRONT_OPS_BACKEND_URL;
  const token = env?.STOREFRONT_OPS_BACKEND_TOKEN;
  if (typeof baseUrl !== 'string' || typeof token !== 'string' || !baseUrl || !token) {
    throw new Error('storefront ops backend configuration missing');
  }
  const url = new URL(path, baseUrl);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('invalid backend url');

  const response = await fetch(url, {
    method: 'POST',
    redirect: 'error',
    cache: 'no-store',
    headers: {
      'Content-Type': 'application/json',
      'X-Directus-Bridge-Token': token,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(2000),
  });
  if (response.status !== 200) throw new Error('storefront ops backend status ' + response.status);
  const payload = await response.json();
  if (!payload || typeof payload.active !== 'boolean' || Object.keys(payload).length !== 1) {
    throw new Error('invalid storefront ops backend response');
  }
  return payload.active;
}
