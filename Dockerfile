# Stage 1: Build Frontend
FROM node:20-slim AS frontend-builder
WORKDIR /app/war-room-ui
COPY war-room-ui/package*.json ./
RUN npm ci
COPY war-room-ui/ ./
RUN npm run build

# Stage 2: Build Rust Gateway
FROM rust:slim-bookworm AS rust-builder
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends build-essential pkg-config libssl-dev && rm -rf /var/lib/apt/lists/*
COPY Cargo.toml Cargo.lock ./
COPY shared/ ./shared/
COPY crates/ ./crates/
RUN cargo build --release -p gateway

# Stage 3: Minimal Production Runtime
FROM debian:bookworm-slim
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
COPY --from=rust-builder /app/target/release/gateway /app/gateway
COPY --from=frontend-builder /app/war-room-ui/dist /app/war-room-ui/dist
RUN mkdir -p /app/data

ENV DATA_DIR=/app/data
ENV PORT=8080
ENV STATIC_DIR=/app/war-room-ui/dist

EXPOSE 8080
CMD ["/app/gateway"]
