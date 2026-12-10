import fs from 'node:fs';
import path from 'node:path';

const raiz = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

if (fs.existsSync(path.join(raiz, '.env'))) {
  process.loadEnvFile(path.join(raiz, '.env'));
}

const num = (nome, padrao) => {
  const v = process.env[nome];
  if (v === undefined || v === '') return padrao;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`Variável ${nome} inválida: ${v}`);
  return n;
};

export const config = {
  raiz,
  telegram: {
    token: process.env.TELEGRAM_BOT_TOKEN || '',
    chatId: process.env.TELEGRAM_CHAT_ID || '',
  },
  ml: {
    clientId: process.env.ML_CLIENT_ID || '',
    clientSecret: process.env.ML_CLIENT_SECRET || '',
  },
  cicloMinutos: num('CICLO_MINUTOS', 10),
  intervaloPorDominioSeg: num('INTERVALO_POR_DOMINIO_SEG', 8),
  reconferirAposMin: num('RECONFERIR_APOS_MIN', 2),
  deteccao: {
    quedaMax: num('QUEDA_MAX', 0.5),
    minObservacoes: num('MIN_OBSERVACOES', 6),
    janelaDias: num('JANELA_DIAS', 30),
    zMin: num('Z_MIN', 4),
    quedaEntreLojas: num('QUEDA_ENTRE_LOJAS', 0.55),
    silencioHoras: num('SILENCIO_HORAS', 12),
  },
  dbPath: path.resolve(raiz, process.env.DB_PATH || './data/monitor.db'),
};
// O token do ML mora junto do banco (pasta data/, fora do controle de versão).
config.ml.arquivoToken = path.join(path.dirname(config.dbPath), 'ml-token.json');

export function carregarWatchlist() {
  const arq = path.join(raiz, 'config', 'watchlist.json');
  if (!fs.existsSync(arq)) {
    throw new Error('config/watchlist.json não existe. Copie config/watchlist.example.json e ajuste.');
  }
  return JSON.parse(fs.readFileSync(arq, 'utf8'));
}
