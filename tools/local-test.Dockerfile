# Test-only runtime. Install dependencies before copying sources to keep warm builds fast.
FROM mcr.microsoft.com/playwright:v1.56.1-noble
RUN apt-get update && apt-get install -y --no-install-recommends jq python3-venv \
    && rm -rf /var/lib/apt/lists/* && python3 -m venv /opt/venv
ENV PATH="/opt/venv/bin:${PATH}" NODE_PATH=/opt/browser/node_modules
RUN npm install --prefix /opt/browser --ignore-scripts --no-audit --no-fund playwright@1.56.1 pngjs@3.4.0
WORKDIR /app
COPY backend/requirements.txt backend/
RUN python3 -m pip install --no-cache-dir -r backend/requirements.txt
COPY package.json package-lock.json ./
COPY client/package.json client/package-lock.json client/
RUN npm ci --ignore-scripts --no-fund --no-audit && npm ci --prefix client --no-fund --no-audit
COPY . .
# The documentation scanner uses the Git index. Do not copy host Git configuration.
RUN git init -q -b main && git add . && git config --global user.name "Test Runner" \
    && git config --global user.email "tests@localhost.invalid"
ARG ARENA_SHA
ARG ARENA_DIRTY
RUN --network=none ARENA_COMMIT_COUNT_OFFLINE=1 npm run build && node tools/precompress.mjs
