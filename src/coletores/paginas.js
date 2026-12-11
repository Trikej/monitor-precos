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
  // Uma AggregateOffer com ofertas dentro é só um resumo: vale a disponibilidade das ofertas individuais.
  const todas = [];
  const juntar = (o) => {
    if (Array.isArray(o)) return o.forEach(juntar);
    if (!o || typeof o !== 'object') return;
    todas.push(o);
    if (o.offers) juntar(o.offers); // ofertas dentro de uma AggregateOffer
  };
  juntar(offers);
  const lista = todas.filter((o) => !(ehTipo(o, 'aggregateoffer') && o.offers) &&
    (ehTipo(o, 'offer') || ehTipo(o, 'aggregateoffer') || o.price != null));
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
      return {
        titulo: n.name ?? null,
        sku: String(n.sku ?? n.productID ?? n.mpn ?? url),
        gtin: gtinValido(n.gtin13 ?? n.gtin ?? n.gtin14 ?? n.gtin12 ?? n.gtin8),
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

// Só aceita GTIN com tamanho e dígito verificador válidos: algumas lojas publicam IDs internos
// no campo gtin, e isso casaria produtos diferentes na comparação entre lojas.
export function gtinValido(v) {
  if (v == null) return null;
  const d = String(v).replace(/\D/g, '');
  if (![8, 12, 13, 14].includes(d.length)) return null;
  const digitos = d.split('').map(Number);
  const verificador = digitos.pop();
  const soma = digitos.reverse().reduce((acc, x, i) => acc + x * (i % 2 === 0 ? 3 : 1), 0);
  if ((10 - (soma % 10)) % 10 !== verificador) return null;
  return d.replace(/^0+/, '');
}

function normalizarSku(sku, url) {
  // Se o JSON-LD não tem SKU, usa a URL sem query como identificador estável.
  if (sku === url) {
    const u = new URL(url);
    return u.host + u.pathname.replace(/\/$/, '');
  }
  return sku;
}

/**
 * Lê todos os produtos com preço de uma página de listagem (categoria ou busca).
 * Uma requisição cobre dezenas de produtos.
 */
export function interpretarListagem(html, urlListagem) {
  const vistos = new Map();
  const visitar = (x) => {
    if (Array.isArray(x)) return x.forEach(visitar);
    if (!x || typeof x !== 'object') return;
    if (ehTipo(x, 'product') && x.offers) {
      const oferta = melhorOferta(x.offers);
      const urlProduto = x.url ?? (Array.isArray(x.offers) ? null : x.offers?.url) ?? null;
      const sku = String(x.sku ?? x.productID ?? urlProduto ?? '');
      if (oferta && sku && !vistos.has(sku)) {
        vistos.set(sku, {
          titulo: x.name ?? null,
          sku,
          gtin: gtinValido(x.gtin13 ?? x.gtin ?? x.gtin14 ?? x.gtin12 ?? x.gtin8),
          url: urlProduto ?? urlListagem,
          ...oferta,
        });
      }
      return;
    }
    for (const v of Object.values(x)) if (v && typeof v === 'object') visitar(v);
  };
  for (const b of extrairJsonLd(html)) visitar(b);
  return [...vistos.values()];
}

export async function* coletarListagens(listagens, log = console) {
  const bloqueados = new Set();
  for (const [loja, urls] of Object.entries(listagens)) {
    for (const url of urls) {
      if (!/^https?:\/\//.test(url)) continue;
      const host = new URL(url).host;
      if (bloqueados.has(host)) continue;
      try {
        if (!(await robotsPermite(url))) {
          yield { loja, url, erro: 'robots.txt não permite' };
          continue;
        }
        const resp = await buscar(url);
        const itens = interpretarListagem(await resp.text(), url);
        if (!itens.length) {
          yield { loja, url, erro: 'listagem sem produtos estruturados (JSON-LD)' };
          continue;
        }
        for (const d of itens) yield { loja, url: d.url, obs: { loja, ...d, listagem: url, freteGratis: null } };
      } catch (e) {
        if (e instanceof ErroHttp && (e.status === 403 || e.status === 401)) {
          bloqueados.add(host);
          log.warn?.(`[${loja}] ${host} respondeu ${e.status}; pulando as listagens da loja neste ciclo.`);
        }
        yield { loja, url, erro: e.message };
      }
    }
  }
}
