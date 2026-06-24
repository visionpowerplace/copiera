FROM node:22-slim

WORKDIR /app

# Install deps first for better layer caching.
COPY package.json package-lock.json* ./
RUN npm install --omit=dev=false --no-audit --no-fund

# Copy the rest of the app.
COPY . .

# Hosting platforms inject PORT; the app reads process.env.PORT (default 8080).
ENV PORT=8080
EXPOSE 8080

# Lightweight container healthcheck hitting the app's /healthz endpoint.
HEALTHCHECK --interval=30s --timeout=4s --start-period=10s \
  CMD node -e "fetch('http://localhost:'+(process.env.PORT||8080)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["npm", "start"]
