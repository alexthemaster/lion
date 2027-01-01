# syntax=docker/dockerfile:1
FROM node:24-alpine

WORKDIR /app

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    LEDGER_DB=/data/finance.db

COPY package.json server.js ./
COPY src ./src
COPY public ./public

RUN mkdir -p /data && chown node:node /data

USER node
VOLUME ["/data"]
EXPOSE 3000

CMD ["node", "server.js"]
