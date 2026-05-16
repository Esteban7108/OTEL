FROM node:20-alpine

WORKDIR /app

COPY package*.json ./
RUN npm install --omit=dev

COPY src/ ./src/

EXPOSE 3001

# Carga la instrumentación ANTES del servidor
CMD ["node", "--require", "./src/instrumentation.js", "src/server.js"]
