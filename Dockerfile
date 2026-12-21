FROM node:22-alpine AS builder
WORKDIR /app
COPY package*.json ./
COPY tsconfig.json tsconfig.build.json ./
COPY src/ ./src/
RUN npm ci && npm run build 

FROM node:22-alpine
LABEL io.modelcontextprotocol.server.name="io.github.letoribo/mcp-graphql-enhanced"
WORKDIR /app
COPY package*.json ./
RUN npm ci --only=production && npm cache clean --force
COPY --from=builder /app/dist ./dist
USER node
ENTRYPOINT ["node", "dist/index.js"]