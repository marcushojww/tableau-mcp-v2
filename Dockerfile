# Builder stage
FROM node:22-alpine AS builder
WORKDIR /app

# Install all dependencies and skip lifecycle scripts
COPY package.json package-lock.json tsconfig.json ./
RUN npm ci --ignore-scripts

# Copy source and build
COPY src ./src
RUN npm run build

# Production stage
FROM node:22-alpine AS runner
WORKDIR /app

# Copy package files and install production dependencies without scripts
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --production --ignore-scripts

# Copy built artifacts from builder
COPY --from=builder /app/build ./build

# Ensure executable permission
RUN chmod +x build/index.js

# Certificate Handling Options:
# The MCP server supports two methods for providing CA certificates:
#
# Option 1 (Recommended for containerized deployments like AWS App Runner):
#   Set NODE_EXTRA_CA_CERTS_CONTENT environment variable with the certificate content
#   as a string. This is ideal when certificates are stored in AWS Secrets Manager
#   and injected as environment variables.
#
# Option 2 (For file-based certificate storage):
#   Copy your certificate file into the image and set NODE_EXTRA_CA_CERTS to the path:
#   COPY sectigo-intermediate.pem /app/certs/sectigo-intermediate.pem
#   ENV NODE_EXTRA_CA_CERTS=/app/certs/sectigo-intermediate.pem
#
# Note: PORT environment variable is automatically set by AWS App Runner.
# The application listens on the port specified by the PORT environment variable.

# Use node to run the MCP server
ENTRYPOINT ["node", "build/index.js"]