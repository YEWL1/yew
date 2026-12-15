# The website only. There is no YEW node in this folder, so nothing here needs a disk.
FROM node:24-slim
WORKDIR /app
COPY package.json ./
COPY server ./server
COPY client ./client
ENV NODE_ENV=production PORT=8080
EXPOSE 8080
USER node
CMD ["node", "server/site.js"]
