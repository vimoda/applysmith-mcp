FROM node:26-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN apk upgrade --no-cache \
 && npm ci --omit=dev \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx
COPY src/ src/
COPY migrations/ migrations/
ENV HOST=0.0.0.0 PORT=8000
USER node
EXPOSE 8000
CMD ["node", "src/main.ts"]
