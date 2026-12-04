FROM node:26-alpine
WORKDIR /app
COPY package.json package-lock.json ./
# Take the base image's pending fixes, install, then drop npm: the app runs on node alone.
RUN apk upgrade --no-cache \
 && npm ci --omit=dev \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx
COPY src/ src/
COPY migrations/ migrations/
# Reachable only on the internal Docker network; publish no ports for this container.
ENV HOST=0.0.0.0 PORT=8000
USER node
EXPOSE 8000
CMD ["node", "src/main.ts"]
