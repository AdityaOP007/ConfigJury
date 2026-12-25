# Build from the repository root, because the lockfile lives there:
#   docker build -f sample-app/Dockerfile .
FROM node:22-alpine AS base
RUN npm install -g pnpm@12.21.0
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY sample-app/package.json sample-app/
# Downloaded packages are kept between builds (the cache mounts below), so a slow
# or broken connection does not start again from zero.
ENV npm_config_store_dir=/pnpm-store

# Stage 1: compile TypeScript, which needs the development packages.
FROM base AS build
# pnpm accepts a failed download of the compiler's platform package, because it is
# "optional". Running the compiler here stops Docker from caching a broken install.
RUN --mount=type=cache,id=configjury-pnpm,target=/pnpm-store \
    pnpm install --frozen-lockfile --filter sample-app && pnpm --filter sample-app exec tsc --version
COPY sample-app/tsconfig.json sample-app/
COPY sample-app/src sample-app/src
RUN pnpm --filter sample-app build

# Stage 2: only the packages the running app needs.
FROM base AS production
RUN --mount=type=cache,id=configjury-pnpm,target=/pnpm-store \
    pnpm install --frozen-lockfile --prod --filter sample-app

# Final image: no compiler, no pnpm, no source code.
FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /repo/sample-app
COPY --from=production /repo/node_modules /repo/node_modules
COPY --from=production /repo/sample-app/node_modules ./node_modules
COPY sample-app/package.json ./
COPY --from=build /repo/sample-app/dist ./dist
# A number, not a name, so Kubernetes can verify it is not root. 1000 is "node".
USER 1000
EXPOSE 8080
CMD ["node", "dist/index.js"]
