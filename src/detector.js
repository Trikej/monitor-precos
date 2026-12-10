// Detecção de preço anormalmente baixo. Funções puras, sem I/O, para facilitar teste.

export function mediana(xs) {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

// Desvio absoluto mediano: robusto a outliers (inclusive aos próprios erros de preço antigos).
export function mad(xs, med = mediana(xs)) {
  return mediana(xs.map((x) => Math.abs(x - med)));
}

const DIVISORES_VIRGULA = [10, 100, 1000];

/**
 * @param {object} p
 * @param {number} p.preco             preço atual observado
 * @param {number[]} p.historico       preços anteriores do MESMO produto/loja (janela de referência)
 * @param {{loja:string,preco:number}[]} p.outrasLojas  preço atual do mesmo GTIN em outras lojas
 * @param {object} p.cfg               config.deteccao
 * @returns {{anomalo:boolean, motivos:string[], referencia:number|null, queda:number|null}}
 */
export function avaliar({ preco, historico = [], outrasLojas = [], cfg }) {
  const motivos = [];
  if (!(preco > 0)) return { anomalo: false, motivos, referencia: null, queda: null };

  let referencia = null;

  // 1) Contra o histórico do próprio produto.
  if (historico.length >= cfg.minObservacoes) {
    const m = mediana(historico);
    // Piso do MAD: preço estável demais (MAD=0) não pode gerar z infinito por centavos.
    const dispersao = Math.max(1.4826 * mad(historico, m), m * 0.02);
    const z = (m - preco) / dispersao;
    const razao = preco / m;
    referencia = m;
    if (razao <= cfg.quedaMax && z >= cfg.zMin) {
      motivos.push(`${pct(1 - razao)} abaixo da mediana de ${cfg.janelaDias} dias (${brl(m)})`);
    }
  }

  // 2) Contra o mesmo produto (GTIN) em outras lojas.
  const precosOutras = outrasLojas.map((o) => o.preco).filter((x) => x > 0);
  let refOutras = null;
  if (precosOutras.length >= 1) {
    refOutras = mediana(precosOutras);
    const razao = preco / refOutras;
    if (razao <= cfg.quedaEntreLojas) {
      const lojas = [...new Set(outrasLojas.map((o) => o.loja))].join(', ');
      motivos.push(`${pct(1 - razao)} abaixo das outras lojas (${lojas}: ${brl(refOutras)})`);
    }
    if (referencia == null) referencia = refOutras;
  }

  // 3) Vírgula deslocada: R$ 1.299,00 virando R$ 12,99 etc.
  //    Funciona com pouco histórico (>= 2 pontos) porque o padrão é muito específico.
  const refVirgula = historico.length >= 2 ? mediana(historico) : refOutras;
  if (refVirgula && preco < refVirgula * 0.5) {
    for (const d of DIVISORES_VIRGULA) {
      if (Math.abs(preco * d - refVirgula) / refVirgula <= 0.12) {
        motivos.push(`parece vírgula deslocada (≈ ${brl(refVirgula)} ÷ ${d})`);
        if (referencia == null) referencia = refVirgula;
        break;
      }
    }
  }

  const queda = referencia ? 1 - preco / referencia : null;
  return { anomalo: motivos.length > 0, motivos, referencia, queda };
}

/**
 * Decide se um alerta deve ser enviado, considerando o último alerta do mesmo produto.
 * Reenvia dentro do período de silêncio só se o preço caiu mais 10% em relação ao último alerta.
 */
export function deveAlertar({ agora, preco, ultimoAlerta, silencioHoras }) {
  if (!ultimoAlerta) return true;
  const dentroDoSilencio = agora - ultimoAlerta.ts < silencioHoras * 3600_000;
  if (!dentroDoSilencio) return true;
  return preco <= ultimoAlerta.preco * 0.9;
}

export const brl = (v) =>
  v == null ? '—' : v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const pct = (x) => `${Math.round(x * 100)}%`;
