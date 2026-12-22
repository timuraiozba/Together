# Build from the main folder:  docker build -f server/Dockerfile -t together .
FROM node:22-alpine
WORKDIR /app
COPY server/package*.json server/
RUN cd server && npm ci --omit=dev
COPY server/*.js server/
COPY web web
ENV PORT=3000 HOST=0.0.0.0
USER node
EXPOSE 3000
CMD ["node", "server/index.js"]
