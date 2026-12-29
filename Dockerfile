FROM golang:1.26.0-bookworm AS contract-renderer
WORKDIR /src
COPY contract-models/atomoschat/*.go contract-models/atomoschat/go.mod contract-models/atomoschat/go.sum ./
RUN CGO_ENABLED=0 go build -trimpath -o /render-atomos-contract .


FROM node:24-bookworm-slim AS api
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY *.mjs ./
COPY --from=contract-renderer /render-atomos-contract /usr/local/bin/render-atomos-contract
COPY contract-models/atomoschat/contract.tmpl.html ./contract-models/atomoschat/contract.tmpl.html

COPY db ./db
COPY public ./public
COPY email ./email
USER node
EXPOSE 3000
CMD ["node","server.mjs"]

FROM nginx:1.28-alpine AS frontend
ENV HUB_API_UPSTREAM=api:3000
COPY docker/nginx.conf /etc/nginx/templates/default.conf.template
COPY public /usr/share/nginx/html

FROM nginx:1.28-alpine AS docuseal-public
COPY docker/docuseal-public.conf /etc/nginx/conf.d/default.conf

FROM postgres:17-bookworm AS database
COPY --chmod=755 docker/init-databases.sh /docker-entrypoint-initdb.d/01-databases.sh
