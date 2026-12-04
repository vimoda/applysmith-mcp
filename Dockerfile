FROM node:26-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src/ src/
COPY migrations/ migrations/
# Reachable only on the internal Docker network; publish no ports for this container.
ENV HOST=0.0.0.0 PORT=8000
USER node
EXPOSE 8000
CMD ["node", "src/main.ts"]
