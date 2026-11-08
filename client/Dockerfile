FROM node:22-alpine AS build

WORKDIR /app/client
COPY client/package*.json ./
RUN npm ci
COPY client/ ./
COPY tools/hoi4-save-snapshotter/snapshotter.ps1 /app/tools/hoi4-save-snapshotter/snapshotter.ps1
RUN npm run build

FROM nginx:1.30.6-alpine-slim@sha256:95af6eee6124ea2ebdee9a62c3de9684a6387a0d1531be13a6fd207c4a2fffaa AS runtime

COPY client/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/server/client/dist /usr/share/nginx/html

EXPOSE 80
