# syntax=docker/dockerfile:1
# Cloudflare Containers run linux/amd64. Build with: docker build --platform linux/amd64 .
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json tsconfig.json tsconfig.build.json ./
RUN npm install --no-audit --no-fund
COPY src ./src
RUN npm run build

FROM node:22-bookworm-slim
# ffmpeg is installed from Debian at BUILD time and is not redistributed by this repo.
# Debian's ffmpeg is built with libx264 (GPL). See THIRD_PARTY.md before publishing built images.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg fonts-dejavu-core ca-certificates \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
# package.json carries "type": "module"; without it Node must guess the module format.
COPY --from=build /app/package.json ./
COPY --from=build /app/dist ./dist
ENV NODE_ENV=production PORT=8080
# The node base image ships a non-root "node" user.
USER node
EXPOSE 8080
CMD ["node", "dist/server.js"]
