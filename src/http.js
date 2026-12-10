// Cliente HTTP educado: limite por domínio, timeout, poucas tentativas e robots.txt.

const UA = 'monitor-precos/0.1 (uso pessoal; baixa frequencia)';
const ultimoAcesso = new Map(); // host -> epoch ms
const robotsCache = new Map(); // host -> { regras, ts }

let intervaloMs = 8000;
export function configurarIntervalo(seg) {
  intervaloMs = seg * 1000;
}

const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

async function aguardarVez(host) {
  const ultimo = ultimoAcesso.get(host) ?? 0;
  // Jitter de até 30% para não bater sempre no mesmo compasso.
  const espera = ultimo + intervaloMs * (1 + Math.random() * 0.3) - Date.now();
  if (espera > 0) await dormir(espera);
  ultimoAcesso.set(host, Date.now());
}

export class ErroHttp extends Error {
  constructor(status, url) {
    super(`HTTP ${status} em ${url}`);
    this.status = status;
  }
}

export async function buscar(url, { headers = {}, timeoutMs = 20000, tentativas = 2, semLimite = false } = {}) {
  const host = new URL(url).host;
  let ultimoErro;
  for (let i = 0; i <= tentativas; i++) {
    if (!semLimite) await aguardarVez(host);
    try {
      const resp = await fetch(url, {
        headers: { 'user-agent': UA, 'accept-language': 'pt-BR,pt;q=0.9', ...headers },
        signal: AbortSignal.timeout(timeoutMs),
        redirect: 'follow',
      });
      // 403/401/404 não melhoram tentando de novo; e insistir depois de um 403 é falta de educação.
      if ([401, 403, 404, 410].includes(resp.status)) throw new ErroHttp(resp.status, url);
      if (resp.status === 429 || resp.status >= 500) {
        ultimoErro = new ErroHttp(resp.status, url);
        await dormir(5000 * (i + 1) ** 2);
        continue;
      }
      if (!resp.ok) throw new ErroHttp(resp.status, url);
      return resp;
    } catch (e) {
      if (e instanceof ErroHttp && e.status !== 429 && e.status < 500) throw e;
      ultimoErro = e;
      await dormir(3000 * (i + 1));
    }
  }
  throw ultimoErro;
}

// --- robots.txt (subconjunto: grupos User-agent: * e Disallow/Allow por prefixo, com * e $) ---

function parseRobots(texto) {
  const grupos = [];
  let atual = null;
  for (const linhaBruta of texto.split(/\r?\n/)) {
    const linha = linhaBruta.replace(/#.*/, '').trim();
    if (!linha) continue;
    const idx = linha.indexOf(':');
    if (idx < 0) continue;
    const campo = linha.slice(0, idx).trim().toLowerCase();
    const valor = linha.slice(idx + 1).trim();
    if (campo === 'user-agent') {
      if (!atual || atual.regras.length) {
        atual = { agentes: [], regras: [] };
        grupos.push(atual);
      }
      atual.agentes.push(valor.toLowerCase());
    } else if ((campo === 'disallow' || campo === 'allow') && atual) {
      atual.regras.push({ permitir: campo === 'allow', padrao: valor });
    }
  }
  const nosso = grupos.find((g) => g.agentes.some((a) => a.startsWith('monitor-precos')));
  const geral = grupos.find((g) => g.agentes.includes('*'));
  return (nosso ?? geral)?.regras ?? [];
}

function casa(padrao, caminho) {
  if (padrao === '') return false;
  const re = new RegExp(
    '^' + padrao.replace(/[.+?^${}()|[\]\\]/g, (c) => (c === '$' ? '$' : '\\' + c)).replace(/\*/g, '.*'),
  );
  return re.test(caminho);
}

export function permitidoPorRegras(regras, caminho) {
  // Regra mais específica (maior padrão) vence; empate favorece Allow.
  let melhor = null;
  for (const r of regras) {
    if (casa(r.padrao, caminho)) {
      if (!melhor || r.padrao.length > melhor.padrao.length ||
          (r.padrao.length === melhor.padrao.length && r.permitir)) melhor = r;
    }
  }
  return melhor ? melhor.permitir : true;
}

export async function robotsPermite(url) {
  const u = new URL(url);
  const cache = robotsCache.get(u.host);
  let regras;
  if (cache && Date.now() - cache.ts < 24 * 3600_000) {
    regras = cache.regras;
  } else {
    try {
      const resp = await buscar(`${u.origin}/robots.txt`, { tentativas: 1 });
      regras = parseRobots(await resp.text());
    } catch (e) {
      // 404 = sem robots.txt = tudo permitido. Outros erros: na dúvida, não acessa (e tenta no próximo ciclo).
      if (!(e instanceof ErroHttp && e.status === 404)) {
        throw new Error(`não consegui ler o robots.txt de ${u.host} (${e.message}); página não acessada`);
      }
      regras = [];
    }
    robotsCache.set(u.host, { regras, ts: Date.now() });
  }
  return permitidoPorRegras(regras, u.pathname + u.search);
}

export { parseRobots as _parseRobots };
