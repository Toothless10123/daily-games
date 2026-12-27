import { DurableObject } from 'cloudflare:workers';
import { GAMES } from '../public/games.js';

const MAX_SUBS = 40; // a free Worker can make 50 outside requests per run
const b64 = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
const text = s => new TextEncoder().encode(s);
const json = (o, status = 200) => Response.json(o, { status, headers: { 'cache-control': 'no-store' } });
// Only real browser push services, so the server can't be pointed at other addresses.
const PUSH_HOSTS = /(^|\.)(fcm\.googleapis\.com|push\.services\.mozilla\.com|push\.apple\.com|notify\.windows\.com)$/;
const goodEndpoint = e => { try { const u = new URL(e); return u.protocol === 'https:' && !u.port && e.length < 1500 && PUSH_HOSTS.test(u.hostname); } catch { return false; } };

// One small database: the push key, the notification sign-ups and the boards people sync.
export class Store extends DurableObject {
  async keys() {
    return this.ctx.blockConcurrencyWhile(async () => {
      let k = await this.ctx.storage.get('vapid');
      if (!k) {
        const p = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
        k = { priv: await crypto.subtle.exportKey('jwk', p.privateKey), pub: b64(await crypto.subtle.exportKey('raw', p.publicKey)) };
        await this.ctx.storage.put('vapid', k);
      }
      return k;
    });
  }
  async publicKey() { return (await this.keys()).pub; }
  async subscribe(s) {
    const key = 'sub:' + b64(await crypto.subtle.digest('SHA-256', text(s.endpoint)));
    const old = await this.ctx.storage.get(key);
    if (!old && (await this.ctx.storage.list({ prefix: 'sub:' })).size >= MAX_SUBS) return false;
    await this.ctx.storage.put(key, { ...s, last: old?.last });
    return true;
  }
  async unsubscribe(endpoint) { await this.ctx.storage.delete('sub:' + b64(await crypto.subtle.digest('SHA-256', text(endpoint)))); }
  async test(endpoint) {
    const s = await this.ctx.storage.get('sub:' + b64(await crypto.subtle.digest('SHA-256', text(endpoint))));
    return s ? this.send(s) : 404;
  }
  async send(s) {
    const k = await this.keys();
    const part = o => b64(text(JSON.stringify(o)));
    const body = part({ typ: 'JWT', alg: 'ES256' }) + '.' + part({ aud: new URL(s.endpoint).origin, exp: Math.floor(Date.now() / 1000) + 43200, sub: s.site });
    const key = await crypto.subtle.importKey('jwk', k.priv, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
    const sig = b64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, text(body)));
    const r = await fetch(s.endpoint, { method: 'POST', headers: { authorization: `vapid t=${body}.${sig}, k=${k.pub}`, ttl: '43200', urgency: 'normal' } });
    return r.status;
  }
  async sendDue(now) {
    for (const [key, s] of await this.ctx.storage.list({ prefix: 'sub:' })) {
      const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: s.tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now).map(x => [x.type, x.value]));
      const day = `${p.year}-${p.month}-${p.day}`, slot = `${p.hour}:${+p.minute < 30 ? '00' : '30'}`;
      if (slot !== s.time || s.last === day) continue;
      try {
        const st = await this.send(s);
        if (st === 404 || st === 410) await this.ctx.storage.delete(key);
        else if (st < 300) await this.ctx.storage.put(key, { ...s, last: day });
        else console.log('push refused', st);
      } catch (e) { console.log('push failed', e.message); }
    }
  }
  // Which games' own sites allow being shown inside another site. Rechecked once a day.
  async frames() {
    const c = await this.ctx.storage.get('frames');
    if (c && Date.now() - c.at < 864e5) return c.map;
    const map = Object.fromEntries(await Promise.all(GAMES.map(async g => [g.id, await framable(g.url)])));
    await this.ctx.storage.put('frames', { at: Date.now(), map });
    return map;
  }
  async board(code) { return (await this.ctx.storage.get('board:' + code)) || {}; }
  async mergeBoard(code, incoming) {
    const b = await this.board(code);
    for (const [id, v] of Object.entries(incoming)) if (v && typeof v === 'object' && (v.t || 0) >= (b[id]?.t || 0)) b[id] = v;
    if (JSON.stringify(b).length > 500000) return null;
    await this.ctx.storage.put('board:' + code, b);
    return b;
  }
}

async function framable(url) {
  try {
    const r = await fetch(url, { headers: { accept: 'text/html' }, signal: AbortSignal.timeout(8000) });
    await r.body?.cancel();
    if (!r.ok || r.headers.get('x-frame-options')) return false;
    const rules = (r.headers.get('content-security-policy') || '').split(/[;,]/).map(x => x.trim().toLowerCase().split(/\s+/)).filter(x => x[0] === 'frame-ancestors');
    return rules.every(x => x.includes('*') || x.includes('https:'));
  } catch { return false; }
}

// Sends the browser to the icon that the game's own page names.
async function icon(id) {
  const g = GAMES.find(x => x.id === id);
  if (!g) return new Response('No such game', { status: 404 });
  let best = null, score = 0;
  try {
    const r = await fetch(g.url, { headers: { accept: 'text/html' }, signal: AbortSignal.timeout(6000) });
    if (r.ok) await new HTMLRewriter().on('link[rel]', { element(e) {
      const rel = e.getAttribute('rel').toLowerCase(), href = e.getAttribute('href');
      if (!href || !/(^|\s)(icon|apple-touch-icon(-precomposed)?)(\s|$)/.test(rel)) return;
      const n = /apple/.test(rel) ? 1000 : /svg/.test(href + e.getAttribute('type')) ? 500 : parseInt(e.getAttribute('sizes')) || 16;
      if (n > score) { const u = new URL(href, r.url || g.url); if (u.protocol === 'https:') { best = u.href; score = n; } }
    } }).transform(r).arrayBuffer();
  } catch (e) { console.log('icon lookup', id, e.message); }
  return new Response(null, { status: 302, headers: { location: best || favicon(g.url), 'cache-control': 'public, max-age=' + (best ? 604800 : 3600) } });
}
const favicon = u => 'https://t1.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&size=128&url=' + encodeURIComponent(u);

export default {
  async fetch(req, env) {
    const u = new URL(req.url), [, , what, arg] = u.pathname.split('/'), m = req.method;
    const store = env.STORE.get(env.STORE.idFromName('main'));
    if (what === 'icon' && m === 'GET') return icon(arg);
    if (what === 'frames' && m === 'GET') return json(await store.frames());
    if (what === 'why' && m === 'GET') { // what each game's site says about being shown inside another site
      return json(Object.fromEntries(await Promise.all(GAMES.map(async g => { try {
        const r = await fetch(g.url, { headers: { accept: 'text/html' }, signal: AbortSignal.timeout(8000) }); await r.body?.cancel();
        return [g.id, [r.status, r.url === g.url ? '' : r.url, r.headers.get('x-frame-options'), (r.headers.get('content-security-policy') || '').match(/frame-ancestors[^;,]*/i)?.[0], r.headers.get('cf-mitigated'), r.headers.get('cross-origin-opener-policy')]];
      } catch (e) { return [g.id, String(e.message)]; } }))));
    }
    if (what === 'key' && m === 'GET') return json({ key: await store.publicKey() });
    if (m !== 'GET' && req.headers.get('origin') !== u.origin) return json({ error: 'Wrong site' }, 403);
    let body = {};
    if (m !== 'GET') {
      const raw = await req.text();
      if (raw.length > 500000) return json({ error: 'Too big' }, 413);
      try { body = JSON.parse(raw); } catch { return json({ error: 'Not JSON' }, 400); }
      if (!body || typeof body !== 'object' || Array.isArray(body)) return json({ error: 'Not JSON' }, 400);
    }
    if (what === 'push' && m === 'POST') {
      if (!goodEndpoint(body.endpoint) || !/^([01]\d|2[0-3]):[03]0$/.test(body.time)) return json({ error: 'Bad sign-up' }, 400);
      try { new Intl.DateTimeFormat('en', { timeZone: body.tz || '' }); } catch { return json({ error: 'Bad time zone' }, 400); }
      const ok = await store.subscribe({ endpoint: body.endpoint, time: body.time, tz: body.tz, site: u.origin });
      return ok ? json({ ok }) : json({ error: 'Full' }, 409);
    }
    if (what === 'push' && m === 'DELETE') { await store.unsubscribe(String(body.endpoint)); return json({ ok: true }); }
    if (what === 'test' && m === 'POST') { const status = await store.test(String(body.endpoint)); return json({ status }, status < 300 ? 200 : 502); }
    if (what === 'board' && /^[a-z0-9]{24}$/.test(arg || '')) {
      if (m === 'GET') return json(await store.board(arg));
      if (m === 'PUT') { const b = await store.mergeBoard(arg, body); return b ? json(b) : json({ error: 'Too big' }, 413); }
    }
    return json({ error: 'Not found' }, 404);
  },
  async scheduled(event, env) { await env.STORE.get(env.STORE.idFromName('main')).sendDue(event.scheduledTime); }
};
