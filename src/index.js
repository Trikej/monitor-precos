import { config, carregarWatchlist } from './config.js';
import { abrirBanco } from './db.js';
import { configurarIntervalo } from './http.js';
import { MercadoLivre } from './coletores/mercadolivre.js';
import { Monitor } from './monitor.js';

const ts = () => new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });
const log = {
  info: (m) => console.log(`${ts()} ${m}`),
  warn: (m) => console.warn(`${ts()} AVISO ${m}`),
  error: (m) => console.error(`${ts()} ERRO ${m}`),
};

const umaVez = process.argv.includes('--once');
configurarIntervalo(config.intervaloPorDominioSeg);

const banco = abrirBanco(config.dbPath);
const ml = new MercadoLivre(config.ml, log);
let parar = false;

for (const sinal of ['SIGINT', 'SIGTERM']) {
  process.on(sinal, () => {
    log.info(`Recebi ${sinal}; encerrando depois do ciclo atual.`);
    parar = true;
    if (umaVez) process.exit(0);
  });
}

if (!config.telegram.token || !config.telegram.chatId) {
  log.warn('Telegram não configurado: alertas vão falhar. Veja o README.');
}
if (!ml.configurado) log.info('Mercado Livre não autorizado ainda (rode scripts/configurar.sh): coletor do ML desligado.');

let monitor;
try {
  monitor = new Monitor({ banco, config, watchlist: carregarWatchlist(), ml, log });
} catch (e) {
  log.error(e.message);
  process.exit(1);
}

while (!parar) {
  // Relê a watchlist a cada ciclo: dá para editar o arquivo sem reiniciar.
  try {
    monitor.watchlist = carregarWatchlist();
  } catch (e) {
    log.warn(`watchlist.json inválido, mantendo a versão anterior: ${e.message}`);
  }
  try {
    await monitor.ciclo();
  } catch (e) {
    log.error(`Ciclo falhou: ${e.stack ?? e.message}`);
  }
  if (umaVez) break;
  const espera = config.cicloMinutos * 60_000;
  for (let t = 0; t < espera && !parar; t += 1000) await new Promise((r) => setTimeout(r, 1000));
}

banco.fechar();
