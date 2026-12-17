FROM docker.io/library/node:22-alpine AS builder

WORKDIR /src
COPY package.json package-lock.json* ./
RUN npm ci

COPY . .
RUN npm run build

FROM docker.io/library/alpine:3.21
COPY --from=builder /src/dist /dist
