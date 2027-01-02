# Vialo remote MCP server (Streamable HTTP at /mcp). Provider-independent: any host that runs a container,
# keeps a persistent volume at /data and puts HTTPS (port 443) in front of port 3000. See docs/remote-mcp.md.
#
#   docker build -t vialo .
#   docker run -p 127.0.0.1:3000:3000 -v vialo-data:/data -e TRANSIT_MCP_HTTP_ALLOWED_HOSTS=localhost \
#     -e TRANSIT_MCP_INGEST_ON_START=1 vialo

FROM node:22-bookworm-slim AS build
WORKDIR /app
# better-sqlite3 ships prebuilt binaries for linux x64/arm64 glibc; the toolchain is the fallback if none matches.
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json tsconfig.page.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev \
 # Fail the build now, not at the first request, if the native SQLite module cannot load here.
 && node -e "new (require('better-sqlite3'))(':memory:').prepare('select 1').get()"

FROM node:22-bookworm-slim
ENV NODE_ENV=production \
    TRANSIT_MCP_DATA_DIR=/data \
    TRANSIT_MCP_HTTP_HOST=0.0.0.0 \
    TRANSIT_MCP_HTTP_PORT=3000
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY LICENSE NOTICE ./
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 3000
# /health answers 503 until the first ingest has built a store; the start period covers that first ingest.
# It sends the first allowed host name as Host, because the server refuses any Host not in its allowlist.
HEALTHCHECK --interval=60s --timeout=5s --start-period=15m --retries=3 \
  CMD node -e "const h=(process.env.TRANSIT_MCP_HTTP_ALLOWED_HOSTS||'localhost').split(',')[0].trim();require('http').get({host:'127.0.0.1',port:process.env.TRANSIT_MCP_HTTP_PORT||3000,path:'/health',headers:{host:h==='*'?'localhost':h}},r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))"
CMD ["node", "dist/src/http.js"]
