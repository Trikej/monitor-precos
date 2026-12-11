// Orquestra um ciclo: coleta -> grava -> avalia -> reconfere -> alerta.

import { avaliar, deveAlertar } from './detector.js';
import { formatarAlerta, enviarTelegram } from './telegram.js';
import { coletarPaginas, coletarListagens } from './coletores/paginas.js';

const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
const CICLOS_ATE_AVISAR_FALHA = 3;

export class Monitor {
  constructor({ banco, config, watchlist, ml, notificar, log = console }) {
    this.banco = banco;
    this.config = config;
    this.watchlist = watchlist;
    this.ml = ml;
    this.notificar = notificar ?? ((texto) => enviarTelegram(config.telegram, texto));
    this.log = log;
    this.falhasSeguidas = new Map(); // loja -> nº de ciclos sem nenhuma leitura
    this.avisadas = new Set();
  }

  /** Avalia uma observação. Retorna 'ok' | 'pendente' | 'alertado' | 'silenciado' | 'aguardando'. */
  async processar(obs, agora = Date.now()) {
    const b = this.banco;
    const cfg = this.config.deteccao;
    const id = b.salvarObservacao(obs, agora);
    if (!obs.disponivel) {
      b.delPendente(id);
      return 'ok';
    }
    const desde = agora - cfg.janelaDias * 86400_000;
    const avaliacao = avaliar({
      preco: obs.preco,
      historico: b.historico(id, desde, agora),
      outrasLojas: b.precosOutrasLojas(obs.gtin, id, obs.loja, agora - 2 * 86400_000),
      cfg,
    });
    const pend = b.getPendente(id);

    if (!avaliacao.anomalo) {
      if (pend) b.delPendente(id);
      return 'ok';
    }
    if (!pend) {
      b.setPendente(id, agora, obs.preco, avaliacao.motivos.join('; '));
      return 'pendente';
    }
    if (agora - pend.detectado < this.config.reconferirAposMin * 60_000) return 'aguardando';

    // Segunda leitura confirmou: alerta (respeitando o período de silêncio).
    b.delPendente(id);
    const ultimo = b.ultimoAlerta(id);
    if (!deveAlertar({ agora, preco: obs.preco, ultimoAlerta: ultimo, silencioHoras: cfg.silencioHoras })) {
      return 'silenciado';
    }
    const produto = b.produto(id);
    await this.notificar(
      formatarAlerta({ produto, preco: obs.preco, avaliacao, vendedor: obs.vendedor, freteGratis: obs.freteGratis }),
    );
    b.registrarAlerta(id, agora, obs.preco, avaliacao.referencia, avaliacao.motivos.join('; '));
    return 'alertado';
  }

  async *fontes(wl) {
    if (wl.mercadolivre?.ativo && this.ml?.configurado) yield* this.ml.coletar(wl.mercadolivre);
    if (wl.paginas?.ativo) {
      if (wl.paginas.listagens) yield* coletarListagens(wl.paginas.listagens, this.log);
      yield* coletarPaginas(wl.paginas.lojas ?? {}, this.log);
    }
  }

  async rodarFontes(wl, contagem, aReconferir) {
    for await (const r of this.fontes(wl)) {
      const c = contagem.porLoja[r.loja] ??= { obs: 0, erros: 0, ultimoErro: null };
      if (r.erro) {
        c.erros++;
        c.ultimoErro = r.erro;
        contagem.erros++;
        this.log.warn?.(`[${r.loja}] ${r.url}: ${r.erro}`);
        continue;
      }
      c.obs++;
      contagem.obs++;
      let status;
      try {
        status = await this.processar(r.obs);
      } catch (e) {
        this.log.error?.(`[${r.loja}] erro ao processar/alertar: ${e.message}`);
        continue;
      }
      contagem[status] = (contagem[status] ?? 0) + 1;
      if (status === 'pendente' && aReconferir) aReconferir.push(r.obs);
    }
  }

  async ciclo() {
    const inicio = Date.now();
    const contagem = { obs: 0, erros: 0, porLoja: {} };
    const aReconferir = [];

    await this.rodarFontes(this.watchlist, contagem, aReconferir);

    // Reconferência rápida só dos suspeitos, para alertar sem esperar o próximo ciclo.
    if (aReconferir.length) {
      this.log.info?.(`${aReconferir.length} suspeito(s); reconferindo em ${this.config.reconferirAposMin} min.`);
      await dormir(this.config.reconferirAposMin * 60_000 + 1000);
      await this.rodarFontes(watchlistDosSuspeitos(this.watchlist, aReconferir), contagem, null);
    }

    await this.verificarSaudeDasLojas(contagem.porLoja);
    const seg = Math.round((Date.now() - inicio) / 1000);
    this.log.info?.(
      `Ciclo em ${seg}s: ${contagem.obs} leituras, ${contagem.erros} erros, ` +
      `${contagem.pendente ?? 0} suspeitos, ${contagem.alertado ?? 0} alertas.`,
    );
    return contagem;
  }

  async verificarSaudeDasLojas(porLoja) {
    for (const [loja, c] of Object.entries(porLoja)) {
      if (c.obs > 0) {
        this.falhasSeguidas.set(loja, 0);
        this.avisadas.delete(loja);
        continue;
      }
      const n = (this.falhasSeguidas.get(loja) ?? 0) + 1;
      this.falhasSeguidas.set(loja, n);
      if (n >= CICLOS_ATE_AVISAR_FALHA && !this.avisadas.has(loja)) {
        this.avisadas.add(loja);
        await this.notificar(
          `⚠️ <b>${loja}</b>: ${n} ciclos seguidos sem conseguir ler nenhum preço.\nÚltimo erro: ${String(c.ultimoErro).slice(0, 300)}`,
        ).catch((e) => this.log.error?.(`Falha ao avisar no Telegram: ${e.message}`));
      }
    }
  }
}

export function watchlistDosSuspeitos(wl, suspeitos) {
  const ml = suspeitos.filter((o) => o.loja === 'mercadolivre').map((o) => o.sku.replace(/^prod:/, ''));
  const lojas = {};
  const listagens = {};
  for (const o of suspeitos) {
    if (o.loja === 'mercadolivre') continue;
    if (o.listagem) {
      const l = (listagens[o.loja] ??= []);
      if (!l.includes(o.listagem)) l.push(o.listagem);
    } else (lojas[o.loja] ??= []).push(o.url);
  }
  const temPaginas = Object.keys(lojas).length || Object.keys(listagens).length;
  return {
    mercadolivre: ml.length ? { ...wl.mercadolivre, ativo: true, categorias: [], itens: ml } : { ativo: false },
    paginas: temPaginas ? { ativo: true, lojas, listagens } : { ativo: false },
  };
}
