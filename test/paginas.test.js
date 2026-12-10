import { test } from 'node:test';
import assert from 'node:assert/strict';
import { interpretarPagina } from '../src/coletores/paginas.js';
import { permitidoPorRegras, _parseRobots } from '../src/http.js';

const pagina = (ld) => `<html><head><script type="application/ld+json">${JSON.stringify(ld)}</script></head></html>`;

test('Product com Offer simples', () => {
  const d = interpretarPagina(pagina({
    '@context': 'https://schema.org', '@type': 'Product', name: 'Geladeira X', sku: 'ABC123', gtin13: '07891234567890',
    offers: { '@type': 'Offer', price: '3299.90', priceCurrency: 'BRL', availability: 'https://schema.org/InStock',
      seller: { '@type': 'Organization', name: 'Loja' } },
  }), 'https://x/p');
  assert.equal(d.preco, 3299.9);
  assert.equal(d.disponivel, true);
  assert.equal(d.sku, 'ABC123');
  assert.equal(d.gtin, '7891234567890');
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
