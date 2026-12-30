FROM node:22-bookworm-slim AS web
WORKDIR /app
COPY package.json package-lock.json ./
COPY client/package.json client/package-lock.json ./client/
RUN npm ci && npm ci --prefix client
COPY tools ./tools
COPY client ./client
# The test catalog generator reads the backend pytest files (feedback #381).
COPY backend/tests ./backend/tests
ARG ARENA_SHA
ARG ARENA_DIRTY
ARG VERCEL
ARG VERCEL_ENV
ARG VERCEL_GIT_COMMIT_SHA
ARG VERCEL_DEPLOYMENT_ID
RUN --mount=type=bind,target=/source ARENA_BUILD_SOURCE=/source npm run build

# FastAPI serves gzip sidecars. The shared build already verified the model packs.
RUN node tools/precompress.mjs

FROM python:3.12-slim
WORKDIR /app
COPY backend/requirements.txt ./backend/requirements.txt
RUN pip install --no-cache-dir -r backend/requirements.txt
COPY backend ./backend
# backend/app/test_suites_catalog.json is not in git; take the copy that
# npm run build generated in the web stage (feedback #381).
COPY --from=web /app/backend/app/test_suites_catalog.json ./backend/app/test_suites_catalog.json
COPY --from=web /app/web ./web
ENV PYTHONPATH=/app/backend
ENV HOST=0.0.0.0
ENV PORT=8000
EXPOSE 8000
CMD ["sh", "-c", "exec python -m uvicorn app.main:app --host 0.0.0.0 --port \"${PORT:-8000}\""]
