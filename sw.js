// Service worker do SamuLab: abre a app sem rede e permite instalá-la no ecrã principal.
// Página (navegação): rede primeiro (cache: 'no-cache'), mas se a cache já a tiver e a rede não responder em 4 s serve-se
// a da cache (a resposta da rede, quando chegar, atualiza a cache); sem rede ou com resposta de erro (404, 5xx) → cache.
// Outros ficheiros da app: rede primeiro, cache se falhar. Scripts de CDN (e letra do Google Fonts): cache primeiro.
// Nunca toca em pedidos ao Dropbox (login, API, ficheiros): vão sempre direto à rede, sem cache.
// Todos os caminhos são relativos: a app é servida numa subpasta (GitHub Pages: /<repo>/).
const CACHE = 'samulab-v4';      // mudar o nome apaga as caches antigas (activate)
const ESPERA_REDE_MS = 4000;
const LOCAIS = ['./', './index.html', './manifest.webmanifest', './icone.png', './logo-verde.png', './logo-branco.png'];
const CDN = [
  'https://cdn.jsdelivr.net/npm/chart.js@4.4.6/dist/chart.umd.js',
  'https://cdn.jsdelivr.net/npm/chartjs-plugin-datalabels@2.2.0/dist/chartjs-plugin-datalabels.min.js'
];
const ANFITRIOES_CDN = ['cdn.jsdelivr.net', 'fonts.googleapis.com', 'fonts.gstatic.com'];

// www.dropbox.com (login), api.dropboxapi.com, content.dropboxapi.com, … (o próprio domínio e subdomínios)
function daDropbox(host) {
  return /(^|\.)(dropbox\.com|dropboxapi\.com)$/i.test(host);
}

self.addEventListener('install', ev => {
  ev.waitUntil((async () => {
    const c = await caches.open(CACHE);
    // Cada ficheiro à parte: se um CDN falhar, a instalação continua com o que deu para guardar.
    await Promise.all([
      ...LOCAIS.map(u => c.add(new Request(u, { cache: 'reload' })).catch(() => {})),
      ...CDN.map(async u => {
        try {
          const r = await fetch(u, { mode: 'cors', credentials: 'omit' });
          if (r.ok) await c.put(u, r);
        } catch {}
      })
    ]);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', ev => {
  ev.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

// Uma resposta de erro (404, 5xx) não substitui a da cache; um redirecionamento (opaqueredirect) segue tal e qual.
const falhou = r => !r.ok && r.type !== 'opaqueredirect';

async function redePrimeiro(ev) {
  const req = ev.request, navegacao = req.mode === 'navigate';
  const c = await caches.open(CACHE);
  const rede = (navegacao ? fetch(req, { cache: 'no-cache' }) : fetch(req)).then(async r => {
    // guarda a página sem o ?code=… / #… do regresso do login
    if (r.ok && r.type === 'basic') {
      const u = new URL(req.url); u.search = ''; u.hash = '';
      await c.put(u.href, r.clone()).catch(() => {});
    }
    return r;
  });
  rede.catch(() => {});      // sem rede: trata-se abaixo (ou já se serviu a da cache)
  const guardado = await c.match(req, { ignoreSearch: true })
    || (navegacao ? await c.match('./', { ignoreSearch: true }) || await c.match('./index.html') : null);
  if (!guardado) return rede;      // nada na cache: o que a rede der (ou o erro)
  let relogio;
  const tempo = navegacao ? new Promise(res => { relogio = setTimeout(() => res(null), ESPERA_REDE_MS); }) : new Promise(() => {});
  try {
    const r = await Promise.race([rede, tempo]);
    if (!r) {      // rede lenta: serve a da cache e deixa a rede acabar de atualizar a cache
      if (ev.waitUntil) ev.waitUntil(rede.catch(() => {}));
      return guardado;
    }
    return falhou(r) ? guardado : r;
  } catch {
    return guardado;
  } finally { clearTimeout(relogio); }
}

async function cachePrimeiro(req) {
  const c = await caches.open(CACHE);
  const guardado = await c.match(req, { ignoreVary: true });
  if (guardado) return guardado;
  const r = await fetch(req);
  // Só respostas CORS com sucesso: uma opaca (no-cors) conta vários MB na quota do site, que também guarda a cópia local.
  if (r.ok) await c.put(req, r.clone()).catch(() => {});
  return r;
}

self.addEventListener('fetch', ev => {
  const req = ev.request;
  const u = new URL(req.url);
  if (daDropbox(u.hostname)) return;        // login, API e ficheiros do Dropbox: só rede, nunca cache
  if (req.method !== 'GET') return;
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return;
  if (ANFITRIOES_CDN.includes(u.hostname)) { ev.respondWith(cachePrimeiro(req)); return; }
  if (u.origin === self.location.origin && u.href.startsWith(self.registration.scope)) {
    ev.respondWith(redePrimeiro(ev));
  }
});
