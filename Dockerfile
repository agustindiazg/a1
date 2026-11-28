# Build the web app
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

# Runtime: the server uses only Node built-ins, so no node_modules are needed.
FROM node:22-alpine
WORKDIR /app
COPY package.json ./
COPY server ./server
COPY shared ./shared
COPY --from=build /app/dist ./dist
ENV NODE_ENV=production PORT=3000 DATABASE_PATH=/data/todo.db
VOLUME /data
EXPOSE 3000
CMD ["npm", "start"]
