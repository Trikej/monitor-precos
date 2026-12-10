import { brl } from './detector.js';

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export async function enviarTelegram({ token, chatId }, texto) {
  if (!token || !chatId) throw new Error('TELEGRAM_BOT_TOKEN e TELEGRAM_CHAT_ID precisam estar no .env');
  const resp = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text: texto, parse_mode: 'HTML', disable_web_page_preview: false }),
    signal: AbortSignal.timeout(15000),
  });
  const j = await resp.json().catch(() => ({}));
  if (!resp.ok || j.ok === false) throw new Error(`Telegram: ${resp.status} ${j.description ?? ''}`.trim());
}

export function formatarAlerta({ produto, preco, avaliacao, vendedor, freteGratis }) {
  const linhas = [
    `🚨 <b>Preço fora da curva</b> — ${esc(produto.loja)}`,
    `<b>${esc(produto.titulo ?? produto.sku)}</b>`,
    '',
    `Agora: <b>${esc(brl(preco))}</b>` + (avaliacao.referencia ? `  (referência ${esc(brl(avaliacao.referencia))})` : ''),
    ...avaliacao.motivos.map((m) => `• ${esc(m)}`),
  ];
  if (vendedor) linhas.push(`Vendedor: ${esc(vendedor)}`);
  if (freteGratis === false) linhas.push('⚠️ Frete não é grátis: confira o valor antes.');
  linhas.push('', 'Confirmado em duas leituras. Confira vendedor, estoque e frete antes de comprar.');
  if (produto.url) linhas.push(`<a href="${esc(produto.url)}">Abrir produto</a>`);
  return linhas.join('\n');
}
