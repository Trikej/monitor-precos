# Monitor de preços fora da curva

Fica de olho em uma lista de produtos e avisa no Telegram quando o preço cai de um jeito que não parece promoção: erro de digitação, vírgula no lugar errado, bug de cadastro.

Roda no Raspberry Pi via Docker. Não tem dependências externas (Node 22 + SQLite embutido).

## Como ele decide que é erro

Para cada leitura, o monitor compara o preço com três referências:

1. **Histórico do próprio produto.** Dispara se o preço ficar pelo menos 50% abaixo da mediana dos últimos 30 dias **e** o escore robusto (baseado no MAD, que não se deixa contaminar por erros antigos) passar de 4. Promoção de 30–40% não dispara.
2. **Mesmo produto em outras lojas**, casado pelo EAN/GTIN. Dispara se o preço ficar pelo menos 45% abaixo da mediana das outras lojas. Funciona desde o primeiro dia, sem precisar de histórico.
3. **Vírgula deslocada.** Detecta quando o preço bate com a referência dividida por 10, 100 ou 1000 (R$ 1.299,00 → R$ 12,99). Precisa de só 2 leituras.

Uma suspeita **não vira alerta na hora**. O monitor espera 2 minutos, lê de novo e só alerta se o preço continuar baixo. Isso elimina leitura quebrada e preço que piscou. Depois do alerta, o mesmo produto fica 12 horas em silêncio, a não ser que caia mais 10%.

Se uma loja passar 3 ciclos sem conseguir ler nenhum preço, você recebe um aviso no Telegram, para não ficar achando que está tudo calmo quando o coletor quebrou.

## De onde vêm os dados

| Fonte | Como lê | Observação |
|---|---|---|
| Mercado Livre | API oficial: mais vendidos das categorias escolhidas + itens fixos | A busca por termo da API retorna 403 para apps de terceiros, por isso a lista vem dos mais vendidos |
| KaBuM, Motorola, Eletroclub e Decathlon (bicicletas) | Dados estruturados (JSON-LD/schema.org) de páginas públicas: **listagens** de categoria (vários produtos por leitura) e páginas de produto | Respeita o robots.txt, espera ~8 s entre acessos ao mesmo site e para de insistir no ciclo se o site responder 403 |
| Magalu, Pichau, Terabyte, Centauro | Fora | Bloqueiam acesso automatizado (HTTP 403) |
| Carrefour, Dell, Caloi | Fora | Não publicam o preço em formato estruturado |
| Amazon | Fora por enquanto | Não publica preço estruturado nas páginas, os termos de uso proíbem coleta automatizada, e a Creators API (sucessora da PA-API) exige 10 vendas qualificadas como afiliado nos últimos 30 dias |

O monitor só enxerga os produtos da lista. Ele não varre o catálogo inteiro das lojas.

## Instalação no Raspberry Pi

### 1. Copiar o projeto

```bash
scp monitor-precos.tar.gz pi@IP-DO-PI:~
ssh pi@IP-DO-PI
tar xzf monitor-precos.tar.gz && cd monitor-precos
mkdir -p data && sudo chown 1000:1000 data
cp .env.example .env
cp config/watchlist.example.json config/watchlist.json
```

### 2. Criar o bot do Telegram

1. No Telegram, fale com **@BotFather**, mande `/newbot` e siga as instruções.
2. Cole o token em `TELEGRAM_BOT_TOKEN` no `.env`.
3. Mande qualquer mensagem para o seu bot novo.
4. Descubra o seu chat id:
   ```bash
   docker compose run --rm monitor-precos node scripts/telegram-chatid.js
   ```
5. Cole o número em `TELEGRAM_CHAT_ID` e teste:
   ```bash
   docker compose run --rm monitor-precos node scripts/telegram-teste.js
   ```

### 3. Mercado Livre (opcional, mas recomendado)

1. Crie um app em <https://developers.mercadolivre.com.br> (Minhas aplicações → Criar uma aplicação). Use como Redirect URI `https://localhost/callback`, habilite o acesso offline (`offline_access`) e só escopos de leitura do Mercado Livre. Desde 30/08/2026, o app do Mercado Livre precisa ser separado do app do Mercado Pago.
2. Rode `scripts/configurar.sh ml`. Ele pede o Client ID e o Client Secret (o segredo não aparece na tela) e mostra um link de autorização. Abra o link no navegador logado no Mercado Livre, autorize e cole de volta o endereço para onde o navegador foi (a página não abre, isso é normal).
3. O script grava a autorização em `data/ml-token.json`, e o monitor renova o acesso sozinho dali em diante. Se a renovação falhar, por exemplo porque o app ficou 4 meses sem uso ou o segredo foi trocado, o log avisa e basta rodar o passo 2 de novo.
4. Em `config/watchlist.json`, ajuste `mercadolivre.categorias`. Só categorias **finais** (sem subcategorias) têm lista de mais vendidos. Os exemplos são Celulares, Notebooks, Placas de Vídeo, Processadores, HDs e SSDs, Monitores, Tablets, Televisores, Consoles, Fones de Ouvido, Smartwatches, Geladeiras e Máquinas de Lavar.

Dos mais vendidos, o monitor acompanha os do tipo item e produto de catálogo. Os do tipo USER_PRODUCT (IDs que começam com MLBU) ficam de fora por enquanto, porque não há forma documentada de um app consultar o preço deles.

### 4. Montar a lista de produtos das outras lojas

Antes de adicionar uma URL, teste se ela pode ser monitorada:

```bash
docker compose run --rm monitor-precos node scripts/testar-url.js "https://www.magazineluiza.com.br/..."
```

- ✅ **Dá para monitorar**: adicione a URL em `paginas.lojas.<loja>` no `watchlist.json`.
- ❌ **robots.txt não permite** ou **HTTP 403**: essa loja não quer acesso automatizado. Não insista nela.
- ❌ **sem preço estruturado**: a página não publica o preço em JSON-LD, então esse coletor não serve para ela.

Dica: escolha produtos populares e caros (celulares, notebooks, TVs, geladeiras, placas de vídeo). É neles que erro de preço vale a pena e é onde costuma aparecer. Coloque o **mesmo produto em várias lojas**: assim a comparação por GTIN funciona desde o primeiro dia.

O `watchlist.json` é relido a cada ciclo, então não precisa reiniciar o monitor depois de editar.

### 5. Subir

```bash
docker compose up -d --build
docker compose logs -f
```

Cada ciclo termina com uma linha de resumo, assim:
`Ciclo em 312s: 148 leituras, 2 erros, 0 suspeitos, 0 alertas.`

## Ajustes (`.env`)

| Variável | Padrão | O que faz |
|---|---|---|
| `CICLO_MINUTOS` | 10 | Intervalo entre ciclos |
| `INTERVALO_POR_DOMINIO_SEG` | 8 | Espera mínima entre acessos ao mesmo site |
| `QUEDA_MAX` | 0.5 | Fração da mediana abaixo da qual dispara (0.5 = 50% abaixo) |
| `QUEDA_ENTRE_LOJAS` | 0.55 | O mesmo, comparando com outras lojas |
| `MIN_OBSERVACOES` | 6 | Leituras mínimas antes de usar o histórico do próprio produto |
| `Z_MIN` | 4 | Rigor do escore robusto |
| `RECONFERIR_APOS_MIN` | 2 | Espera antes da segunda leitura |
| `SILENCIO_HORAS` | 12 | Tempo sem repetir alerta do mesmo produto |

Com 100 URLs por loja e 8 s de intervalo, cada loja leva uns 15 minutos por volta. Se a lista crescer, aumente `CICLO_MINUTOS` em vez de diminuir o intervalo.

## Antes de comprar

- O alerta confirma o preço, mas não o resto. **Confira vendedor, estoque e frete** antes de pagar. Frete absurdo compensando preço baixo é o truque mais comum.
- Em erro grosseiro e evidente, a Justiça costuma aceitar que a loja cancele o pedido. Conte com estorno em boa parte dos casos de preço muito fora da curva.

## Testes

```bash
npm test
```

São 23 testes, cobrindo a detecção, a leitura de JSON-LD, o robots.txt e o fluxo completo de suspeita → reconferência → alerta → silêncio.
