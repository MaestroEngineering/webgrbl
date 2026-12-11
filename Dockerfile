# Stage 1: test + build. A failing test fails the image build, so a broken
# version can never be deployed.
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json ./
COPY src ./src
COPY scripts ./scripts
COPY test ./test
ARG GIT_SHA=docker
ENV GIT_SHA=$GIT_SHA
RUN npm test && npm run build

# Stage 2: static hosting
FROM nginx:1.27-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1/healthz || exit 1
