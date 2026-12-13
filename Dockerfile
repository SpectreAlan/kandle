# kandle-mcp: the MCP server for Kandle, started over stdio.
#
#   docker build -t kandle-mcp .
#   docker run -i --rm kandle-mcp
#
# The server talks MCP on stdin and stdout. Its bridge to the Kandle tab listens on
# 127.0.0.1 inside the container, so pairing with a browser needs `--network host`
# (Linux) or running kandle-mcp directly with npx, as the README describes.
FROM node:24-slim
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/mcp/package.json packages/mcp/
RUN pnpm install --frozen-lockfile --filter kandle-mcp... --ignore-scripts
COPY packages/mcp packages/mcp
RUN pnpm --filter kandle-mcp build
USER node
ENTRYPOINT ["node", "packages/mcp/bin/kandle-mcp.js"]
