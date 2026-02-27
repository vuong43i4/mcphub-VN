FROM node:20-alpine

WORKDIR /app

COPY package.json ./
RUN npm install --omit=dev

COPY server.js ./

ENV MCP_MEMORY_FILE=/data/memory-store.json
ENV MCP_MEMORY_MAX_ITEMS=20000

VOLUME ["/data"]

CMD ["node", "server.js"]
