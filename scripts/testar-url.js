// Testa se uma URL de produto pode ser monitorada: robots.txt + preço estruturado na página.
// Uso: npm run testar-url -- https://www.loja.com.br/produto/123
import { robotsPermite, buscar } from '../src/http.js';
import { interpretarPagina } from '../src/coletores/paginas.js';
import { brl } from '../src/detector.js';

const url = process.argv[2];
if (!url) {
  console.error('Uso: npm run testar-url -- <url-do-produto>');
  process.exit(1);
}
try {
  if (!(await robotsPermite(url))) {
    console.log('❌ O robots.txt da loja não permite acessar essa página. Não dá para monitorar.');
    process.exit(2);
  }
  const resp = await buscar(url, { tentativas: 0 });
  const d = interpretarPagina(await resp.text(), url);
  if (!d) {
    console.log('❌ A página carregou, mas não tem preço estruturado (JSON-LD). Esse coletor não serve para essa loja.');
    process.exit(3);
  }
  console.log('✅ Dá para monitorar.');
  console.log(`   ${d.titulo}\n   Preço: ${brl(d.preco)} | Disponível: ${d.disponivel ? 'sim' : 'não'} | GTIN: ${d.gtin ?? '—'} | SKU: ${d.sku}`);
} catch (e) {
  console.log(`❌ Não consegui ler a página: ${e.message}`);
  if (/HTTP 403/.test(e.message)) console.log('   A loja bloqueia acesso automatizado. Não insista nessa loja.');
  process.exit(4);
}
