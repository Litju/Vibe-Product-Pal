# The two images VPPBench uses. Candidate code runs only in `box`; the evaluator's browser and
# HTTP checks run only in `probe`. Neither image contains a task, an oracle or an answer.
FROM node:24.14.0-slim@sha256:d8e448a56fc63242f70026718378bd4b00f8c82e78d20eefb199224a4d8e33d8 AS box
RUN npm install --global --ignore-scripts pnpm@9.15.4 && npm cache clean --force \
  && mkdir -p /app /data /store && chown node:node /app /data /store
USER node
WORKDIR /app
CMD ["sleep", "infinity"]

FROM node:24.14.0-slim@sha256:d8e448a56fc63242f70026718378bd4b00f8c82e78d20eefb199224a4d8e33d8 AS probe
RUN apt-get update && apt-get install --yes --no-install-recommends chromium fonts-liberation \
  && rm -rf /var/lib/apt/lists/*
RUN mkdir -p /tools/probe && cd /tools \
  && npm install --ignore-scripts --no-audit --no-fund puppeteer-core@25.19.0 axe-core@4.10.2
ENV HOME=/tmp
USER node
# Node looks for packages in the folders above a script, so a probe mounted here finds them.
WORKDIR /tools/probe
