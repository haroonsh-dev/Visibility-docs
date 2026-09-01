FROM node:20-alpine
WORKDIR /app

# Browser API base. Kept as the host-agnostic same-origin "/api" so the built
# bundle works from any hostname (LAN IP, localhost, …); Next.js rewrites
# /api/* to DOCS_API_PROXY_TARGET at runtime (see next.config.ts).
ARG NEXT_PUBLIC_API_URL=/api
ENV NEXT_PUBLIC_API_URL=${NEXT_PUBLIC_API_URL}

COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build
EXPOSE 3124
ENV PORT=3124
CMD ["npm", "run", "start", "--", "-p", "3124"]
