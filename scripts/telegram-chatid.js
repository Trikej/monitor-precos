// Mostra o chat_id de quem mandou mensagem para o bot. Mande um "oi" pro bot antes de rodar.
import { config } from '../src/config.js';

if (!config.telegram.token) {
  console.error('Preencha TELEGRAM_BOT_TOKEN no .env primeiro.');
  process.exit(1);
}
const resp = await fetch(`https://api.telegram.org/bot${config.telegram.token}/getUpdates`);
const j = await resp.json();
if (!j.ok) {
  console.error('Telegram recusou:', j.description);
  process.exit(1);
}
const chats = new Map();
for (const u of j.result ?? []) {
  const c = (u.message ?? u.channel_post ?? u.my_chat_member)?.chat;
  if (c) chats.set(c.id, c.title ?? [c.first_name, c.last_name].filter(Boolean).join(' ') ?? c.username);
}
if (!chats.size) {
  console.log('Nenhuma mensagem encontrada. Mande qualquer mensagem pro bot no Telegram e rode de novo.');
} else {
  for (const [id, nome] of chats) console.log(`${id}\t${nome}`);
  console.log('\nCopie o número para TELEGRAM_CHAT_ID no .env.');
}
