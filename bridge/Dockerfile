FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server.js ./
USER node
ENV LISTEN_HOST=127.0.0.1 LISTEN_PORT=8998 SYNCPLAY_HOST=127.0.0.1 SYNCPLAY_PORT=8999
CMD ["node", "server.js"]
