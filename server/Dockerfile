FROM node:22-alpine

WORKDIR /app

# Dipendenze di build per better-sqlite3 su Alpine
RUN apk add --no-cache python3 make g++

COPY package*.json ./
RUN npm ci --omit=dev

COPY index.js ./
COPY telegram-bot.mjs ./

ENV HOST=0.0.0.0
ENV PORT=3001
ENV DB_PATH=/data/db.sqlite

RUN mkdir -p /data
VOLUME ["/data"]

EXPOSE 3001

CMD ["node", "index.js"]


