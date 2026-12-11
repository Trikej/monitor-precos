// Teste de ponta a ponta do fluxo (sem rede): grava histórico, detecta, reconfere e alerta uma vez.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { abrirBanco } from '../src/db.js';
import { Monitor, watchlistDosSuspeitos } from '../src/monitor.js';

const config = {
  reconferirAposMin: 2,
  deteccao: { quedaMax: 0.5, minObservacoes: 6, janelaDias: 30, zMin: 4, quedaEntreLojas: 0.55, silencioHoras: 12 },
};

function novo() {
  const banco = abrirBanco(':memory:');
  const enviados = [];
  const m = new Monitor({ banco, config, watchlist: {}, notificar: async (t) => enviados.push(t), log: {} });
  return { m, enviados, banco };
}

const obs = (preco, extra = {}) => ({
  loja: 'magalu', sku: 'X1', titulo: 'Notebook Y', url: 'https://loja/p/X1', gtin: '789',
  preco, disponivel: true, freteGratis: true, vendedor: 'Magalu', ...extra,
});

test('fluxo completo: histórico -> suspeito -> confirmado -> 1 alerta -> silêncio', async () => {
  const { m, enviados } = novo();
  const H = 3600_000;
  let t = Date.now() - 10 * 24 * H;
  for (const p of [3999, 3999, 4099, 3899, 3999, 3999, 4049]) {
    assert.equal(await m.processar(obs(p), t), 'ok');
    t += 24 * H;
  }
  assert.equal(await m.processar(obs(399.9), t), 'pendente');
  assert.equal(await m.processar(obs(399.9), t + 30_000), 'aguardando');
  assert.equal(await m.processar(obs(399.9), t + 3 * 60_000), 'alertado');
  assert.equal(enviados.length, 1);
  assert.match(enviados[0], /Notebook Y/);
  assert.match(enviados[0], /R\$\s?399,90/);
  assert.match(enviados[0], /vírgula deslocada/);

  // Continua baixo: suspeita de novo, mas o silêncio segura o segundo alerta.
  assert.equal(await m.processar(obs(399.9), t + 20 * 60_000), 'pendente');
  assert.equal(await m.processar(obs(399.9), t + 23 * 60_000), 'silenciado');
  assert.equal(enviados.length, 1);
});

test('erro de preço que some antes da reconferência não alerta', async () => {
  const { m, enviados } = novo();
  let t = Date.now() - 10 * 86400_000;
  for (let i = 0; i < 7; i++, t += 86400_000) await m.processar(obs(1000), t);
  assert.equal(await m.processar(obs(300), t), 'pendente');
  assert.equal(await m.processar(obs(1000), t + 3 * 60_000), 'ok');
  assert.equal(await m.processar(obs(1000), t + 6 * 60_000), 'ok');
  assert.equal(enviados.length, 0);
});

test('comparação entre lojas pelo GTIN funciona desde o primeiro dia', async () => {
  const { m, enviados } = novo();
  const t = Date.now();
  await m.processar(obs(2999, { loja: 'kabum', sku: 'K1' }), t);
  await m.processar(obs(3099, { loja: 'terabyte', sku: 'T1' }), t);
  assert.equal(await m.processar(obs(999, { sku: 'M1' }), t + 1000), 'pendente');
  assert.equal(await m.processar(obs(999, { sku: 'M1' }), t + 4 * 60_000), 'alertado');
  assert.match(enviados[0], /outras lojas/);
});

test('produto indisponível não gera alerta', async () => {
  const { m } = novo();
  let t = Date.now() - 10 * 86400_000;
  for (let i = 0; i < 7; i++, t += 86400_000) await m.processar(obs(1000), t);
  assert.equal(await m.processar(obs(10, { disponivel: false }), t), 'ok');
});

test('aviso quando uma loja passa 3 ciclos sem nenhuma leitura', async () => {
  const { m, enviados } = novo();
  const falha = { magalu: { obs: 0, erros: 5, ultimoErro: 'HTTP 403' } };
  await m.verificarSaudeDasLojas(falha);
  await m.verificarSaudeDasLojas(falha);
  assert.equal(enviados.length, 0);
  await m.verificarSaudeDasLojas(falha);
  await m.verificarSaudeDasLojas(falha);
  assert.equal(enviados.length, 1);
  assert.match(enviados[0], /magalu.*3 ciclos/s);
});

test('watchlist de reconferência só com os suspeitos', () => {
  const wl = watchlistDosSuspeitos({ mercadolivre: { apenas_novo: true, categorias: ['MLB1'] } }, [
    { loja: 'mercadolivre', sku: 'prod:MLB999' },
    { loja: 'mercadolivre', sku: 'MLB123' },
    { loja: 'magalu', url: 'https://m/p/1' },
  ]);
  assert.deepEqual(wl.mercadolivre.itens, ['MLB999', 'MLB123']);
  assert.deepEqual(wl.mercadolivre.categorias, []);
  assert.deepEqual(wl.paginas.lojas, { magalu: ['https://m/p/1'] });
});

test('reconferência de item vindo de listagem relê a listagem, sem repetir', () => {
  const wl = watchlistDosSuspeitos({}, [
    { loja: 'kabum', sku: '1', url: 'https://k/p/1', listagem: 'https://k/cat' },
    { loja: 'kabum', sku: '2', url: 'https://k/p/2', listagem: 'https://k/cat' },
  ]);
  assert.deepEqual(wl.paginas.listagens, { kabum: ['https://k/cat'] });
  assert.deepEqual(wl.paginas.lojas, {});
});
