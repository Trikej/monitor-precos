import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function abrirBanco(arquivo) {
  if (arquivo !== ':memory:') fs.mkdirSync(path.dirname(arquivo), { recursive: true });
  const db = new DatabaseSync(arquivo);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS produtos (
      id          TEXT PRIMARY KEY,      -- "loja:sku"
      loja        TEXT NOT NULL,
      sku         TEXT NOT NULL,
      titulo      TEXT,
      url         TEXT,
      gtin        TEXT,
      atualizado  INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_produtos_gtin ON produtos(gtin);

    CREATE TABLE IF NOT EXISTS precos (
      produto_id  TEXT NOT NULL,
      ts          INTEGER NOT NULL,       -- epoch ms
      preco       REAL NOT NULL,
      disponivel  INTEGER NOT NULL,
      frete_gratis INTEGER,
      vendedor    TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_precos_prod_ts ON precos(produto_id, ts);

    CREATE TABLE IF NOT EXISTS pendentes (
      produto_id  TEXT PRIMARY KEY,
      detectado   INTEGER NOT NULL,
      preco       REAL NOT NULL,
      motivo      TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS alertas (
      produto_id  TEXT NOT NULL,
      ts          INTEGER NOT NULL,
      preco       REAL NOT NULL,
      referencia  REAL,
      motivo      TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_alertas_prod_ts ON alertas(produto_id, ts);
  `);

  const st = {
    upsertProduto: db.prepare(`
      INSERT INTO produtos (id, loja, sku, titulo, url, gtin, atualizado)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        titulo = COALESCE(excluded.titulo, produtos.titulo),
        url = COALESCE(excluded.url, produtos.url),
        gtin = COALESCE(excluded.gtin, produtos.gtin),
        atualizado = excluded.atualizado`),
    inserirPreco: db.prepare(`
      INSERT INTO precos (produto_id, ts, preco, disponivel, frete_gratis, vendedor)
      VALUES (?, ?, ?, ?, ?, ?)`),
    historico: db.prepare(`
      SELECT preco FROM precos
      WHERE produto_id = ? AND ts >= ? AND ts < ? AND disponivel = 1
      ORDER BY ts`),
    precosOutrasLojas: db.prepare(`
      SELECT p.loja AS loja, (
        SELECT pr.preco FROM precos pr
        WHERE pr.produto_id = p.id AND pr.disponivel = 1 AND pr.ts >= ?
        ORDER BY pr.ts DESC LIMIT 1
      ) AS preco
      FROM produtos p
      WHERE p.gtin = ? AND p.id <> ? AND p.loja <> ?`),
    produto: db.prepare(`SELECT * FROM produtos WHERE id = ?`),
    getPendente: db.prepare(`SELECT * FROM pendentes WHERE produto_id = ?`),
    setPendente: db.prepare(`
      INSERT INTO pendentes (produto_id, detectado, preco, motivo) VALUES (?, ?, ?, ?)
      ON CONFLICT(produto_id) DO NOTHING`),
    delPendente: db.prepare(`DELETE FROM pendentes WHERE produto_id = ?`),
    ultimoAlerta: db.prepare(`
      SELECT * FROM alertas WHERE produto_id = ? ORDER BY ts DESC LIMIT 1`),
    inserirAlerta: db.prepare(`
      INSERT INTO alertas (produto_id, ts, preco, referencia, motivo) VALUES (?, ?, ?, ?, ?)`),
  };

  return {
    db,
    salvarObservacao(obs, ts = Date.now()) {
      const id = `${obs.loja}:${obs.sku}`;
      st.upsertProduto.run(id, obs.loja, obs.sku, obs.titulo ?? null, obs.url ?? null, obs.gtin ?? null, ts);
      st.inserirPreco.run(
        id, ts, obs.preco, obs.disponivel ? 1 : 0,
        obs.freteGratis == null ? null : (obs.freteGratis ? 1 : 0),
        obs.vendedor ?? null,
      );
      return id;
    },
    historico(produtoId, desde, ate) {
      return st.historico.all(produtoId, desde, ate).map((r) => r.preco);
    },
    precosOutrasLojas(gtin, produtoId, loja, desde) {
      if (!gtin) return [];
      return st.precosOutrasLojas.all(desde, gtin, produtoId, loja).filter((r) => r.preco != null);
    },
    produto: (id) => st.produto.get(id),
    getPendente: (id) => st.getPendente.get(id),
    setPendente: (id, ts, preco, motivo) => st.setPendente.run(id, ts, preco, motivo),
    delPendente: (id) => st.delPendente.run(id),
    ultimoAlerta: (id) => st.ultimoAlerta.get(id),
    registrarAlerta: (id, ts, preco, ref, motivo) => st.inserirAlerta.run(id, ts, preco, ref ?? null, motivo),
    fechar: () => db.close(),
  };
}
