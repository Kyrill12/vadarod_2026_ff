FROM node:24-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY --chown=node:node src ./src
COPY --chown=node:node public ./public
COPY --chown=node:node data/organizers.sqlite ./data/organizers.sqlite
RUN mkdir -p /app/.local && chown node:node /app/.local
USER node
ENV NODE_ENV=production
EXPOSE 4173
CMD ["node", "src/server.mjs"]
