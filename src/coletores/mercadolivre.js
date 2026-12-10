// Coletor do Mercado Livre pela API oficial.
// A busca por termo (/sites/MLB/search) está bloqueada para apps de terceiros, então a lista
// de observação vem dos "mais vendidos" de cada categoria (/highlights) + itens fixos do config.

import fs from 'node:fs';
import { buscar, ErroHttp } from '../http.js';

const API = 'https://api.mercadolibre.com';
const REFRESH_DESTAQUES_MS = 6 * 3600_000;

/**
 * Autenticação: fluxo authorization_code documentado pelo ML.
 * O scripts/configurar.sh faz a autorização inicial e grava data/ml-token.json;
 * daqui em diante o monitor renova com o refresh_token (que o ML troca a cada renovação,
 * por isso o arquivo é regravado toda vez).
 */
export class MercadoLivre {
  constructor({ clientId, clientSecret, arquivoToken }, log = console, fetchFn = fetch) {
    this.clientId = clientId;
    this.clientSecret = clientSecret;
    this.arquivoToken = arquivoToken;
    this.log = log;
    this.fetch = fetchFn;
    this.destaques = new Map(); // categoria -> { ts, refs: [{id,type}] }
    this.avisouUserProduct = false;
  }

  get configurado() {
    return Boolean(this.clientId && this.clientSecret && this.arquivoToken && fs.existsSync(this.arquivoToken));
  }

  lerToken() {
    return JSON.parse(fs.readFileSync(this.arquivoToken, 'utf8'));
  }

  gravarToken(t) {
    const tmp = `${this.arquivoToken}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(t), { mode: 0o600 });
    fs.renameSync(tmp, this.arquivoToken);
  }

  async autenticar() {
    const t = this.lerToken();
    if (t.access_token && Date.now() < (t.expira_em ?? 0) - 5 * 60_000) return t.access_token;
    if (!t.refresh_token) throw new Error('ML: sem refresh_token. Rode scripts/configurar.sh de novo.');
    const resp = await this.fetch(`${API}/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: this.clientId,
        client_secret: this.clientSecret,
        refresh_token: t.refresh_token,
      }),
      signal: AbortSignal.timeout(20000),
    });
    const j = await resp.json().catch(() => ({}));
    if (!resp.ok || !j.access_token) {
      const motivo = j.error ?? `HTTP ${resp.status}`;
      throw new Error(`ML: não consegui renovar o acesso (${motivo}). Se persistir, rode scripts/configurar.sh de novo.`);
    }
    this.gravarToken({
      access_token: j.access_token,
      refresh_token: j.refresh_token ?? t.refresh_token,
      expira_em: Date.now() + (j.expires_in ?? 21600) * 1000,
    });
    return j.access_token;
  }

  async get(caminho) {
    const token = await this.autenticar();
    // A API do ML tem limite próprio por app; não precisa do intervalo de "site público".
    const resp = await buscar(`${API}${caminho}`, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
      semLimite: true,
    });
    return resp.json();
  }

  async refsDaCategoria(cat) {
    const c = this.destaques.get(cat);
    if (c && Date.now() - c.ts < REFRESH_DESTAQUES_MS) return c.refs;
    const j = await this.get(`/highlights/MLB/category/${encodeURIComponent(cat)}`);
    const todos = j.content ?? [];
    // USER_PRODUCT (MLBU...) não tem preço consultável por app de terceiros de forma documentada;
    // por enquanto ficam de fora. ITEM e PRODUCT (catálogo) têm.
    const refs = todos.filter((r) => r.type === 'ITEM' || r.type === 'PRODUCT');
    const ignorados = todos.length - refs.length;
    if (ignorados && !this.avisouUserProduct) {
      this.avisouUserProduct = true;
      this.log.info?.(`ML: mais vendidos do tipo USER_PRODUCT são ignorados (${ignorados} em ${cat}).`);
    }
    this.destaques.set(cat, { ts: Date.now(), refs });
    return refs;
  }

  /**
   * @param {{categorias:string[], itens:string[], apenas_loja_oficial:boolean, apenas_novo:boolean}} cfg
   */
  async *coletar(cfg) {
    const itens = new Set();
    const produtos = new Set();
    for (const id of cfg.itens ?? []) (/^MLB\d+$/.test(id) ? itens : produtos).add(id);

    for (const cat of cfg.categorias ?? []) {
      try {
        for (const r of await this.refsDaCategoria(cat)) (r.type === 'ITEM' ? itens : produtos).add(r.id);
      } catch (e) {
        yield { loja: 'mercadolivre', url: cat, erro: `destaques da categoria ${cat}: ${e.message}` };
        if (e instanceof ErroHttp && e.status === 403) break; // app sem permissão: não insiste
      }
    }

    // Itens: multiget de 20 em 20.
    const listaItens = [...itens];
    for (let i = 0; i < listaItens.length; i += 20) {
      const lote = listaItens.slice(i, i + 20);
      try {
        const resp = await this.get(`/items?ids=${lote.join(',')}`);
        for (const { code, body } of resp) {
          if (code !== 200 || !body) continue;
          const obs = this.deItem(body, cfg);
          if (obs) yield { loja: 'mercadolivre', url: body.permalink, obs };
        }
      } catch (e) {
        yield { loja: 'mercadolivre', url: lote.join(','), erro: `itens: ${e.message}` };
      }
    }

    // Produtos de catálogo: preço do vencedor da buy box.
    for (const id of produtos) {
      try {
        const p = await this.get(`/products/${encodeURIComponent(id)}`);
        const obs = this.deProduto(p, cfg);
        if (obs) yield { loja: 'mercadolivre', url: p.permalink, obs };
      } catch (e) {
        yield { loja: 'mercadolivre', url: id, erro: `produto ${id}: ${e.message}` };
      }
    }
  }

  deItem(b, cfg) {
    if (cfg.apenas_novo && b.condition && b.condition !== 'new') return null;
    if (cfg.apenas_loja_oficial && !b.official_store_id) return null;
    return {
      loja: 'mercadolivre',
      sku: b.id,
      titulo: b.title,
      url: b.permalink,
      gtin: gtinDeAtributos(b.attributes),
      preco: b.price,
      disponivel: b.status === 'active' && (b.available_quantity ?? 1) > 0,
      freteGratis: b.shipping?.free_shipping ?? null,
      vendedor: b.official_store_id ? `loja oficial ${b.official_store_id}` : `seller ${b.seller_id}`,
    };
  }

  deProduto(p, cfg) {
    const w = p.buy_box_winner;
    if (!w || !(w.price > 0)) return null;
    if (cfg.apenas_novo && w.condition && w.condition !== 'new') return null;
    if (cfg.apenas_loja_oficial && !w.official_store_id) return null;
    return {
      loja: 'mercadolivre',
      sku: `prod:${p.id}`,
      titulo: p.name,
      url: p.permalink,
      gtin: gtinDeAtributos(p.attributes),
      preco: w.price,
      disponivel: true,
      freteGratis: w.shipping?.free_shipping ?? null,
      vendedor: w.official_store_id ? `loja oficial ${w.official_store_id}` : `seller ${w.seller_id}`,
    };
  }
}

function gtinDeAtributos(attrs) {
  const a = (attrs ?? []).find((x) => x.id === 'GTIN');
  const v = a?.value_name ?? a?.values?.[0]?.name;
  if (!v) return null;
  // Pode vir "7891234567890, 7891234567891": usa o primeiro.
  return String(v).split(/[,;\s]+/)[0].replace(/\D/g, '').replace(/^0+/, '') || null;
}
