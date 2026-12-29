# syntax=docker/dockerfile:1
FROM node:22.22.0-bookworm-slim AS web-build
WORKDIR /work
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

FROM rust:1.94.0-bookworm AS rust-source
WORKDIR /work
COPY backend/Cargo.toml backend/Cargo.lock ./
COPY backend/src ./src
COPY backend/migrations ./migrations

FROM rust-source AS rust-build
RUN --mount=type=cache,id=my-kiot-cargo-registry,target=/usr/local/cargo/registry,sharing=locked \
    --mount=type=cache,id=my-kiot-cargo-target,target=/work/target,sharing=locked \
    cargo build --locked && cp target/debug/my-kiot /usr/local/bin/my-kiot

FROM rust-build AS backend-test
RUN rustup component add rustfmt clippy
RUN --mount=type=cache,id=my-kiot-cargo-registry,target=/usr/local/cargo/registry,sharing=locked \
    --mount=type=cache,id=my-kiot-cargo-target,target=/work/target,sharing=locked \
    cargo fmt --check && cargo clippy --locked --all-targets -- -D warnings && cargo test --locked

FROM debian:bookworm-slim AS app
RUN apt-get update && apt-get install -y --no-install-recommends fonts-dejavu-core && rm -rf /var/lib/apt/lists/*
COPY --from=rust-build /usr/local/bin/my-kiot /usr/local/bin/my-kiot
COPY --from=web-build /work/dist /usr/local/share/my-kiot/web
ENV WEB_DIR=/usr/local/share/my-kiot/web
USER 10001:10001
ENTRYPOINT ["/usr/local/bin/my-kiot"]
