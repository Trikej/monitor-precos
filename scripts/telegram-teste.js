import { config } from '../src/config.js';
import { enviarTelegram } from '../src/telegram.js';

await enviarTelegram(config.telegram, '✅ Monitor de preços conectado. Os alertas vão chegar aqui.');
console.log('Mensagem de teste enviada.');
