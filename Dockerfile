# The website, the relay and the read-only index of launchpad and DEX events. Contract addresses come from
# contracts/deployments/ink.json (written by the deploy script) or from YEW_* variables. Mount a disk at DATA_DIR to keep
# the index across restarts; without one it reads Ink again from the deployment block.
FROM node:24-slim
WORKDIR /app
COPY package.json ./
COPY server ./server
COPY client ./client
COPY contracts/deployments ./contracts/deployments
ENV NODE_ENV=production PORT=8080
EXPOSE 8080
USER node
CMD ["node", "server/site.js"]
