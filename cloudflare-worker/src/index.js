const PHOTO_PREFIX = 'family/photos/';

function isAllowedOrigin(origin, env) {
  const configured = (env.ALLOWED_ORIGINS || env.ALLOWED_ORIGIN || '')
    .split(',')
    .map(value => value.trim())
    .filter(Boolean);
  if (configured.includes(origin)) return true;

  // Autorise les URLs de déploiement Preview du projet Vercel uniquement.
  return /^https:\/\/mignot-family-[a-z0-9-]+-strikeshynis-projects\.vercel\.app$/i.test(origin);
}

function corsHeaders(request, env) {
  const origin = request.headers.get('Origin') || '';
  const headers = {
    'Access-Control-Allow-Methods': 'GET, PUT, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin',
  };
  if (origin && isAllowedOrigin(origin, env)) {
    headers['Access-Control-Allow-Origin'] = origin;
  }
  return headers;
}

function json(data, status, cors) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...cors },
  });
}

function decodeBase64Url(value) {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - normalized.length % 4) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}

async function verifyPhotoToken(request, env) {
  const header = request.headers.get('Authorization') || '';
  const match = header.match(/^Bearer (.+)$/i);
  if (!match || !env.PHOTO_JWT_SECRET) return false;
  const parts = match[1].split('.');
  if (parts.length !== 3) return false;
  try {
    const [encodedHeader, encodedPayload, encodedSignature] = parts;
    const tokenHeader = JSON.parse(new TextDecoder().decode(decodeBase64Url(encodedHeader)));
    const payload = JSON.parse(new TextDecoder().decode(decodeBase64Url(encodedPayload)));
    if (tokenHeader.alg !== 'HS256' || payload.sub !== 'family' || !Number.isFinite(payload.exp)) return false;
    if (payload.exp <= Math.floor(Date.now() / 1000)) return false;
    const key = await crypto.subtle.importKey(
      'raw', new TextEncoder().encode(env.PHOTO_JWT_SECRET),
      { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']
    );
    return await crypto.subtle.verify(
      'HMAC', key, decodeBase64Url(encodedSignature),
      new TextEncoder().encode(encodedHeader + '.' + encodedPayload)
    );
  } catch {
    return false;
  }
}

export default {
  async fetch(request, env) {
    const cors = corsHeaders(request, env);
    if (request.method === 'OPTIONS') {
      if (!cors['Access-Control-Allow-Origin']) {
        return new Response(null, { status: 403, headers: cors });
      }
      return new Response(null, { status: 204, headers: cors });
    }

    const origin = request.headers.get('Origin');
    if (origin && !cors['Access-Control-Allow-Origin']) {
      return json({ error: 'Origine non autorisée.' }, 403, cors);
    }

    const url = new URL(request.url);
    if (!await verifyPhotoToken(request, env)) return json({ error: 'Authentification requise.' }, 401, cors);

    if (url.pathname === '/manifest' && request.method === 'GET') {
      const manifest = {};
      let cursor;
      do {
        const page = await env.PHOTOS.list({ prefix: PHOTO_PREFIX, cursor, limit: 1000 });
        for (const object of page.objects) {
          const match = object.key.match(/^family\/photos\/(ID-\d+)\/thumb\.jpg$/i);
          if (match) manifest[match[1].toUpperCase()] = object.uploaded.getTime();
        }
        cursor = page.truncated ? page.cursor : undefined;
      } while (cursor);
      return json(manifest, 200, cors);
    }

    const match = url.pathname.match(/^\/photo\/(ID-\d{1,8})\/(original|thumb)\.jpg$/i);
    if (!match) return json({ error: 'Ressource inconnue.' }, 404, cors);
    const personId = match[1].toUpperCase();
    const variant = match[2].toLowerCase();
    const key = PHOTO_PREFIX + personId + '/' + variant + '.jpg';

    if (request.method === 'GET') {
      const object = await env.PHOTOS.get(key);
      if (!object) return json({ error: 'Photo introuvable.' }, 404, cors);
      const headers = new Headers(cors);
      object.writeHttpMetadata(headers);
      headers.set('Content-Type', 'image/jpeg');
      headers.set('Cache-Control', 'private, max-age=900');
      headers.set('Vary', 'Authorization, Origin');
      headers.set('ETag', object.httpEtag);
      if (request.headers.get('If-None-Match') === object.httpEtag) {
        return new Response(null, { status: 304, headers });
      }
      return new Response(object.body, { headers });
    }

    if (request.method === 'PUT') {
      if (!['image/jpeg', 'image/pjpeg'].includes(request.headers.get('Content-Type') || '')) {
        return json({ error: 'Seules les images JPEG sont acceptées.' }, 415, cors);
      }
      const bytes = await request.arrayBuffer();
      if (!bytes.byteLength || bytes.byteLength > 10 * 1024 * 1024) {
        return json({ error: 'Fichier vide ou trop volumineux (10 Mo maximum).' }, 413, cors);
      }
      await env.PHOTOS.put(key, bytes, {
        httpMetadata: { contentType: 'image/jpeg', cacheControl: 'private, max-age=900' },
        customMetadata: { personId, variant, uploadedAt: new Date().toISOString() },
      });
      return json({ success: true }, 200, cors);
    }

    return json({ error: 'Méthode non autorisée.' }, 405, cors);
  },
};
