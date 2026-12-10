// Coletor genérico: lê o preço do JSON-LD (schema.org/Product) da página pública do produto.
// É o mesmo dado que as lojas publicam para o Google Shopping; não depende de API interna.

import { buscar, robotsPermite, ErroHttp } from '../http.js';

export function extrairJsonLd(html) {
  const blocos = [];
  const re = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html))) {
    try {
      blocos.push(JSON.parse(m[1].trim()));
    } catch {
      // Algumas lojas publicam JSON-LD malformado; ignora o bloco.
    }
  }
  return blocos;
}

function* nos(x) {
  if (Array.isArray(x)) for (const i of x) yield* nos(i);
  else if (x && typeof x === 'object') {
    yield x;
    if (x['@graph']) yield* nos(x['@graph']);
  }
}

const ehTipo = (n, t) => [].concat(n['@type'] ?? []).some((x) => String(x).toLowerCase() === t);

function numero(v) {
  if (typeof v === 'number') return v;
  if (typeof v !== 'string') return NaN;
  const s = v.trim();
  // "1.299,90" (pt-BR) ou "1299.90" (padrão schema.org)
  if (/,\d{1,2}$/.test(s)) return Number(s.replace(/\./g, '').replace(',', '.'));
  return Number(s.replace(/,/g, ''));
}

function melhorOferta(offers) {
  const lista = [...nos(offers)].filter((o) => ehTipo(o, 'offer') || ehTipo(o, 'aggregateoffer') || o.price != null);
  let melhor = null;
  for (const o of lista) {
    const preco = numero(o.price ?? o.lowPrice ?? o.priceSpecification?.price);
    if (!(preco > 0)) continue;
    const disp = String(o.availability ?? '').toLowerCase();
    const disponivel = disp === '' || /instock|limitedavailability|onlineonly|preorder/.test(disp);
    const vendedor = o.seller?.name ?? null;
    const cand = { preco, disponivel, vendedor };
    // Prefere oferta disponível; entre disponíveis, a mais barata.
    if (!melhor || (cand.disponivel && !melhor.disponivel) ||
        (cand.disponivel === melhor.disponivel && cand.preco < melhor.preco)) melhor = cand;
  }
  return melhor;
}

export function interpretarPagina(html, url) {
  for (const bloco of extrairJsonLd(html)) {
    for (const n of nos(bloco)) {
      if (!ehTipo(n, 'product') || !n.offers) continue;
      const oferta = melhorOferta(n.offers);
      if (!oferta) continue;
      const gtin = n.gtin13 ?? n.gtin ?? n.gtin14 ?? n.gtin12 ?? n.gtin8 ?? null;
      return {
        titulo: n.name ?? null,
        sku: String(n.sku ?? n.productID ?? n.mpn ?? url),
        gtin: gtin ? String(gtin).replace(/\D/g, '').replace(/^0+/, '') || null : null,
        ...oferta,
      };
    }
  }
  // Plano B: meta tags Open Graph de produto.
  const meta = (prop) =>
    html.match(new RegExp(`<meta[^>]+property=["']${prop}["'][^>]+content=["']([^"']+)["']`, 'i'))?.[1] ??
    html.match(new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+property=["']${prop}["']`, 'i'))?.[1];
  const preco = numero(meta('product:price:amount') ?? meta('og:price:amount') ?? '');
  if (preco > 0) {
    return { titulo: meta('og:title') ?? null, sku: url, gtin: null, preco, disponivel: true, vendedor: null };
  }
  return null;
}

/**
 * Coleta uma lista de URLs agrupadas por loja.
 * @returns {AsyncGenerator<{obs?:object, erro?:string, url:string, loja:string}>}
 */
export async function* coletarPaginas(lojas, log = console) {
  const bloqueados = new Set(); // host que respondeu 403 neste ciclo: para de insistir
  for (const [loja, urls] of Object.entries(lojas)) {
    for (const url of urls) {
      if (!/^https?:\/\//.test(url) || url.includes('COLE-AQUI')) continue;
      const host = new URL(url).host;
      if (bloqueados.has(host)) continue;
      try {
        if (!(await robotsPermite(url))) {
          yield { loja, url, erro: 'robots.txt não permite' };
          continue;
        }
        const resp = await buscar(url);
        const dados = interpretarPagina(await resp.text(), url);
        if (!dados) {
          yield { loja, url, erro: 'página sem preço estruturado (JSON-LD)' };
          continue;
        }
        yield { loja, url, obs: { loja, url, ...dados, sku: normalizarSku(dados.sku, url), freteGratis: null } };
      } catch (e) {
        if (e instanceof ErroHttp && (e.status === 403 || e.status === 401)) {
          bloqueados.add(host);
          log.warn?.(`[${loja}] ${host} respondeu ${e.status}; pulando o resto da loja neste ciclo.`);
        }
        yield { loja, url, erro: e.message };
      }
    }
  }
}

function normalizarSku(sku, url) {
  // Se o JSON-LD não tem SKU, usa a URL sem query como identificador estável.
  if (sku === url) {
    const u = new URL(url);
    return u.host + u.pathname.replace(/\/$/, '');
  }
  return sku;
}
