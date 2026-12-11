import { test } from 'node:test';
import assert from 'node:assert/strict';
import { interpretarPagina, gtinValido, interpretarListagem } from '../src/coletores/paginas.js';
import { permitidoPorRegras, _parseRobots } from '../src/http.js';

const pagina = (ld) => `<html><head><script type="application/ld+json">${JSON.stringify(ld)}</script></head></html>`;

test('Product com Offer simples', () => {
  const d = interpretarPagina(pagina({
    '@context': 'https://schema.org', '@type': 'Product', name: 'Geladeira X', sku: 'ABC123', gtin13: '07891234567895',
    offers: { '@type': 'Offer', price: '3299.90', priceCurrency: 'BRL', availability: 'https://schema.org/InStock',
      seller: { '@type': 'Organization', name: 'Loja' } },
  }), 'https://x/p');
  assert.equal(d.preco, 3299.9);
  assert.equal(d.disponivel, true);
  assert.equal(d.sku, 'ABC123');
  assert.equal(d.gtin, '7891234567895');
  assert.equal(d.vendedor, 'Loja');
});

test('Product dentro de @graph, AggregateOffer e preço em formato brasileiro', () => {
  const d = interpretarPagina(pagina({
    '@graph': [{ '@type': 'BreadcrumbList' }, {
      '@type': ['Product'], name: 'TV', sku: 9,
      offers: { '@type': 'AggregateOffer', lowPrice: '2.499,00', highPrice: '2.899,00' },
    }],
  }), 'https://x/p');
  assert.equal(d.preco, 2499);
  assert.equal(d.sku, '9');
});

test('várias ofertas: prefere a disponível mais barata', () => {
  const d = interpretarPagina(pagina({
    '@type': 'Product', name: 'SSD',
    offers: [
      { '@type': 'Offer', price: 199, availability: 'https://schema.org/OutOfStock' },
      { '@type': 'Offer', price: 349, availability: 'https://schema.org/InStock' },
      { '@type': 'Offer', price: 329, availability: 'InStock' },
    ],
  }), 'https://x/p');
  assert.equal(d.preco, 329);
  assert.equal(d.disponivel, true);
});

test('produto esgotado vem como indisponível', () => {
  const d = interpretarPagina(pagina({
    '@type': 'Product', name: 'A', offers: { '@type': 'Offer', price: 10, availability: 'https://schema.org/OutOfStock' },
  }), 'https://x/p');
  assert.equal(d.disponivel, false);
});

test('JSON-LD malformado é ignorado e cai no Open Graph', () => {
  const html = `<script type="application/ld+json">{quebrado</script>
    <meta property="og:title" content="Fone"><meta property="product:price:amount" content="149.90">`;
  const d = interpretarPagina(html, 'https://x/p');
  assert.equal(d.preco, 149.9);
});

test('página sem preço estruturado retorna null', () => {
  assert.equal(interpretarPagina('<html><body>R$ 10</body></html>', 'https://x/p'), null);
});

test('robots.txt: Disallow, Allow mais específico e curinga', () => {
  const regras = _parseRobots(`
User-agent: Googlebot
Disallow: /

User-agent: *
Disallow: /checkout
Disallow: /*?q=
Allow: /checkout/ajuda
`);
  assert.equal(permitidoPorRegras(regras, '/produto/123'), true);
  assert.equal(permitidoPorRegras(regras, '/checkout/pagar'), false);
  assert.equal(permitidoPorRegras(regras, '/checkout/ajuda'), true);
  assert.equal(permitidoPorRegras(regras, '/busca?q=tv'), false);
});

test('GTIN: aceita EAN válido e descarta IDs internos e dígito errado', () => {
  assert.equal(gtinValido('7891234567895'), '7891234567895');
  assert.equal(gtinValido('07891234567895'), '7891234567895');
  assert.equal(gtinValido('711719573470'), '711719573470');
  assert.equal(gtinValido('1798'), null);
  assert.equal(gtinValido('7891234567890'), null);
  assert.equal(gtinValido(undefined), null);
});

test('listagem: extrai vários produtos, ignora duplicados e lê a disponibilidade dentro da AggregateOffer', () => {
  const html = pagina({ '@type': 'ItemList', itemListElement: [
    { '@type': 'ListItem', item: { '@type': 'Product', name: 'A', sku: '1', url: 'https://l/p/1',
      offers: { '@type': 'Offer', price: 100, availability: 'https://schema.org/InStock' } } },
    { '@type': 'ListItem', item: { '@type': 'Product', name: 'B', sku: '2',
      offers: { '@type': 'AggregateOffer', lowPrice: 2449.9, offers: [
        { '@type': 'Offer', price: 2449.9, availability: 'http://schema.org/OutOfStock' } ] } } },
    { '@type': 'ListItem', item: { '@type': 'Product', name: 'A de novo', sku: '1',
      offers: { '@type': 'Offer', price: 90 } } },
  ] });
  const itens = interpretarListagem(html, 'https://l/categoria');
  assert.equal(itens.length, 2);
  assert.deepEqual(itens.map((i) => [i.sku, i.preco, i.disponivel, i.url]), [
    ['1', 100, true, 'https://l/p/1'],
    ['2', 2449.9, false, 'https://l/categoria'],
  ]);
});
