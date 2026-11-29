# Build the web app
FROM node:22.23-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

# Runtime: the server uses only Node built-ins, so no node_modules are needed.
FROM node:22.23-alpine
WORKDIR /app
COPY package.json ./
COPY server ./server
COPY shared ./shared
COPY --from=build /app/dist ./dist
ENV NODE_ENV=production PORT=3000 DATABASE_PATH=/data/todo.db
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s CMD wget -qO /dev/null http://127.0.0.1:3000/api/health || exit 1
# node directly (not `npm start`), so SIGTERM from `docker stop` reaches the server.
CMD ["node", "--disable-warning=ExperimentalWarning", "server/index.ts"]
