# 默认由 Docker 构建。Colima 虚拟机离线时可使用宿主机预编译的 Linux 产物。
ARG ARTIFACTS=compiled
FROM node:26-alpine AS web
WORKDIR /web
COPY web-react/package*.json ./
RUN npm ci --no-audit --no-fund
COPY web-react/ ./
RUN npm run build

FROM golang:1.27.5-alpine AS api
WORKDIR /src
COPY server-go/go.mod server-go/go.sum ./
RUN go mod download
COPY server-go/ ./
RUN CGO_ENABLED=0 go build -trimpath -o /cloud ./cmd/cloud

FROM mwader/static-ffmpeg:8.0.1 AS media
FROM scratch AS compiled
COPY --from=web /web/dist /dist
COPY --from=api /cloud /cloud
COPY --from=media /ffmpeg /ffmpeg

FROM scratch AS local
COPY .colima/build/ /

FROM ${ARTIFACTS} AS artifacts
WORKDIR /seed/private
FROM scratch
WORKDIR /app/server-go
COPY --from=artifacts --chown=10001:10001 /dist /app/web/dist
COPY --from=artifacts --chmod=755 /cloud /ffmpeg /bin/
# 新命名卷从此目录继承应用用户的所有权。
COPY --from=artifacts --chown=10001:10001 /seed/ /data/
LABEL privatecloud.schema="0011" privatecloud.storage="bind-v2"
USER 10001:10001
ENV PC_ENV=dev PC_ROOT=/data/private/cloud PC_FFMPEG=/bin/ffmpeg
EXPOSE 8000
ENTRYPOINT ["/bin/cloud"]
CMD ["container"]
