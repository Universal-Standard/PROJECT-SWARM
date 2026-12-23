# Stage 1: Dependencies
FROM node:22-alpine AS deps
WORKDIR /app

# Copy package files
COPY package.json package-lock.json ./

# Install production dependencies without running lifecycle scripts
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund --legacy-peer-deps && \
    npm cache clean --force

# Stage 2: Builder
FROM node:22-alpine AS builder
WORKDIR /app

# Copy package files
COPY package.json package-lock.json ./

# Install all dependencies (including dev)
RUN npm ci --ignore-scripts --no-audit --no-fund --legacy-peer-deps

# Copy source code
COPY . .

# Build client and server
RUN npm run build

# Stage 3: Development (explicit --target development)
FROM node:22-alpine AS development
WORKDIR /app

# Install dependencies
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund --legacy-peer-deps

# Copy source
COPY . .

# Expose port and dev server port
EXPOSE 5000 5173

# Run in development mode
CMD ["npm", "run", "dev"]

# Stage 4: Runner (default production image)
FROM node:22-alpine AS runner
WORKDIR /app

# Set environment
ENV NODE_ENV=production
ENV PORT=5000

# Create non-root user
RUN addgroup --system --gid 1001 nodejs && \
    adduser --system --uid 1001 appuser

# Copy dependencies from deps stage
COPY --from=deps --chown=appuser:nodejs /app/node_modules ./node_modules

# Copy built application from builder
COPY --from=builder --chown=appuser:nodejs /app/dist ./dist
COPY --from=builder --chown=appuser:nodejs /app/package.json ./

# Copy necessary runtime files
COPY --chown=appuser:nodejs shared ./shared

# Switch to non-root user
USER appuser

# Expose port
EXPOSE 5000

# Health check
HEALTHCHECK --interval=30s --timeout=3s --start-period=40s --retries=3 \
    CMD node -e "require('http').get('http://127.0.0.1:' + (process.env.PORT || 5000) + '/health', (r) => { process.exit(r.statusCode === 200 ? 0 : 1); }).on('error', () => process.exit(1))"

# Start application
CMD ["node", "dist/index.js"]
