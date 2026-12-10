FROM node:22-bookworm-slim

ENV NODE_ENV=production TZ=America/Sao_Paulo
WORKDIR /app

# Sem dependências externas: só o código.
COPY package.json ./
COPY src ./src
COPY scripts ./scripts

USER node
CMD ["node", "--no-warnings=ExperimentalWarning", "src/index.js"]
