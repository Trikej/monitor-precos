// Manda para o Telegram um resumo do monitor e um alerta SIMULADO, montado com um produto real
// já monitorado. Serve para ver o formato do alerta sem esperar um erro de preço de verdade.
// Uso: npm run telegram:demo   (ou: docker compose exec monitor-precos node scripts/telegram-demo.js)
import { config } from '../src/config.js';
import { abrirBanco } from '../src/db.js';
import { avaliar, brl } from '../src/detector.js';
import { enviarTelegram, formatarAlerta } from '../src/telegram.js';

const banco = abrirBanco(config.dbPath);
const db = banco.db;
const porLoja = db.prepare('SELECT loja, COUNT(*) AS n FROM produtos GROUP BY loja ORDER BY n DESC').all();
const leituras = db.prepare('SELECT COUNT(*) AS n FROM precos').get().n;
const ultima = db.prepare('SELECT MAX(ts) AS ts FROM precos').get().ts;
const total = porLoja.reduce((s, l) => s + l.n, 0);

await enviarTelegram(config.telegram, [
  '📊 <b>Monitor de preços: status</b>',
  `${total} produtos em ${porLoja.length} lojas, ${leituras} leituras gravadas.`,
  ...porLoja.map((l) => `• ${l.loja}: ${l.n}`),
  `Última leitura: ${new Date(ultima).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })}`,
].join('\n'));

// Produto real, disponível e caro, para a simulação.
const p = db.prepare(`
  SELECT p.*, pr.preco FROM produtos p
  JOIN precos pr ON pr.produto_id = p.id
  WHERE pr.disponivel = 1 AND pr.ts = (SELECT MAX(ts) FROM precos WHERE produto_id = p.id)
  ORDER BY pr.preco DESC LIMIT 1 OFFSET 3`).get();

const precoErro = Math.round(p.preco) / 100; // simula vírgula deslocada
const historico = Array(8).fill(p.preco);
const avaliacao = avaliar({ preco: precoErro, historico, cfg: config.deteccao });
const texto = formatarAlerta({ produto: p, preco: precoErro, avaliacao, vendedor: null, freteGratis: null })
  .replace('🚨 <b>Preço fora da curva</b>', '🧪 <b>SIMULAÇÃO, NÃO É REAL</b>: assim chega um alerta\n🚨 <b>Preço fora da curva</b>');
await enviarTelegram(config.telegram, texto);
console.log(`Enviado: status + alerta simulado de "${p.titulo}" (${brl(p.preco)} → ${brl(precoErro)}).`);
banco.fechar();
