import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MercadoLivre } from '../src/coletores/mercadolivre.js';

function arquivoTemp(conteudo) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ml-'));
  const arq = path.join(dir, 'ml-token.json');
  if (conteudo) fs.writeFileSync(arq, JSON.stringify(conteudo));
  return arq;
}

test('sem arquivo de token o coletor fica desligado', () => {
  const ml = new MercadoLivre({ clientId: 'a', clientSecret: 'b', arquivoToken: arquivoTemp() }, {});
  assert.equal(ml.configurado, false);
});

test('token ainda válido é reutilizado sem chamar a API', async () => {
  const arq = arquivoTemp({ access_token: 'AT1', refresh_token: 'RT1', expira_em: Date.now() + 3600_000 });
  let chamadas = 0;
  const ml = new MercadoLivre({ clientId: 'a', clientSecret: 'b', arquivoToken: arq }, {}, async () => { chamadas++; });
  assert.equal(ml.configurado, true);
  assert.equal(await ml.autenticar(), 'AT1');
  assert.equal(chamadas, 0);
});

test('token vencido é renovado e o novo refresh_token é gravado', async () => {
  const arq = arquivoTemp({ access_token: 'AT1', refresh_token: 'RT1', expira_em: Date.now() - 1000 });
  let corpo;
  const fakeFetch = async (url, opts) => {
    corpo = Object.fromEntries(new URLSearchParams(opts.body.toString()));
    return { ok: true, status: 200, json: async () => ({ access_token: 'AT2', refresh_token: 'RT2', expires_in: 21600 }) };
  };
  const ml = new MercadoLivre({ clientId: 'id', clientSecret: 'sec', arquivoToken: arq }, {}, fakeFetch);
  assert.equal(await ml.autenticar(), 'AT2');
  assert.equal(corpo.grant_type, 'refresh_token');
  assert.equal(corpo.refresh_token, 'RT1');
  const salvo = JSON.parse(fs.readFileSync(arq, 'utf8'));
  assert.equal(salvo.refresh_token, 'RT2');
  assert.ok(salvo.expira_em > Date.now() + 3600_000);
  assert.equal((fs.statSync(arq).mode & 0o777).toString(8), '600');
});

test('falha na renovação explica o que fazer', async () => {
  const arq = arquivoTemp({ refresh_token: 'RT1', expira_em: 0 });
  const fakeFetch = async () => ({ ok: false, status: 400, json: async () => ({ error: 'invalid_grant' }) });
  const ml = new MercadoLivre({ clientId: 'id', clientSecret: 'sec', arquivoToken: arq }, {}, fakeFetch);
  await assert.rejects(ml.autenticar(), /invalid_grant.*configurar\.sh/);
});

test('converte item e produto de catálogo em observação, com filtros', () => {
  const ml = new MercadoLivre({ clientId: 'a', clientSecret: 'b', arquivoToken: 'x' }, {});
  const cfg = { apenas_novo: true, apenas_loja_oficial: true };
  const item = {
    id: 'MLB1', title: 'TV 55', permalink: 'https://ml/1', price: 2999, status: 'active', available_quantity: 3,
    condition: 'new', official_store_id: 77, seller_id: 9, shipping: { free_shipping: true },
    attributes: [{ id: 'GTIN', value_name: '07891234567890, 123' }],
  };
  const o = ml.deItem(item, cfg);
  assert.equal(o.sku, 'MLB1');
  assert.equal(o.gtin, '7891234567890');
  assert.equal(o.disponivel, true);
  assert.equal(ml.deItem({ ...item, official_store_id: null }, cfg), null);
  assert.equal(ml.deItem({ ...item, condition: 'used' }, cfg), null);

  const prod = { id: 'MLB99', name: 'iPhone', permalink: 'https://ml/p', attributes: [],
    buy_box_winner: { price: 4999, official_store_id: 5, seller_id: 1, shipping: { free_shipping: false } } };
  const p = ml.deProduto(prod, cfg);
  assert.equal(p.sku, 'prod:MLB99');
  assert.equal(p.freteGratis, false);
  assert.equal(ml.deProduto({ ...prod, buy_box_winner: null }, cfg), null);
});
