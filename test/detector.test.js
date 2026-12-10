import { test } from 'node:test';
import assert from 'node:assert/strict';
import { avaliar, deveAlertar, mediana, mad } from '../src/detector.js';

const cfg = { quedaMax: 0.5, minObservacoes: 6, janelaDias: 30, zMin: 4, quedaEntreLojas: 0.55, silencioHoras: 12 };
const estavel = [1299, 1299, 1349, 1299, 1279, 1299, 1319, 1299];

test('mediana e MAD', () => {
  assert.equal(mediana([3, 1, 2]), 2);
  assert.equal(mediana([4, 1, 2, 3]), 2.5);
  assert.equal(mad([1, 1, 2, 2, 4, 6, 9]), 1);
});

test('preço normal não dispara', () => {
  const r = avaliar({ preco: 1249, historico: estavel, cfg });
  assert.equal(r.anomalo, false);
});

test('promoção forte mas plausível (-35%) não dispara', () => {
  const r = avaliar({ preco: 849, historico: estavel, cfg });
  assert.equal(r.anomalo, false);
});

test('queda de 70% contra o histórico dispara', () => {
  const r = avaliar({ preco: 389, historico: estavel, cfg });
  assert.equal(r.anomalo, true);
  assert.match(r.motivos.join(), /abaixo da mediana/);
  assert.equal(r.referencia, 1299);
});

test('vírgula deslocada é reconhecida mesmo com pouco histórico', () => {
  const r = avaliar({ preco: 12.99, historico: [1299, 1299], cfg });
  assert.equal(r.anomalo, true);
  assert.match(r.motivos.join(), /vírgula deslocada .*÷ 100/);
});

test('sem histórico, compara com outras lojas pelo GTIN', () => {
  const outras = [{ loja: 'kabum', preco: 3999 }, { loja: 'terabyte', preco: 4099 }];
  assert.equal(avaliar({ preco: 3899, outrasLojas: outras, cfg }).anomalo, false);
  const r = avaliar({ preco: 1499, outrasLojas: outras, cfg });
  assert.equal(r.anomalo, true);
  assert.match(r.motivos.join(), /outras lojas \(kabum, terabyte/);
});

test('histórico curto demais não compara com a própria mediana', () => {
  const r = avaliar({ preco: 500, historico: [1299, 1299, 1299], cfg });
  assert.equal(r.anomalo, false);
});

test('preço muito estável (MAD = 0) não vira alerta por centavos', () => {
  const r = avaliar({ preco: 1289, historico: Array(10).fill(1299), cfg });
  assert.equal(r.anomalo, false);
});

test('preço zero ou inválido é ignorado', () => {
  assert.equal(avaliar({ preco: 0, historico: estavel, cfg }).anomalo, false);
  assert.equal(avaliar({ preco: NaN, historico: estavel, cfg }).anomalo, false);
});

test('silêncio: não repete alerta, a não ser que caia mais 10%', () => {
  const agora = Date.now();
  const ultimo = { ts: agora - 3600_000, preco: 400 };
  assert.equal(deveAlertar({ agora, preco: 400, ultimoAlerta: ultimo, silencioHoras: 12 }), false);
  assert.equal(deveAlertar({ agora, preco: 350, ultimoAlerta: ultimo, silencioHoras: 12 }), true);
  assert.equal(deveAlertar({ agora: agora + 13 * 3600_000, preco: 400, ultimoAlerta: ultimo, silencioHoras: 12 }), true);
  assert.equal(deveAlertar({ agora, preco: 400, ultimoAlerta: undefined, silencioHoras: 12 }), true);
});
