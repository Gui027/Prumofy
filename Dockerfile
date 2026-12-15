FROM node:22-alpine
WORKDIR /app
COPY . .
RUN mkdir -p /app/data && chown -R node:node /app/data
USER node
ENV DATA_DIR=/app/data NODE_ENV=production
EXPOSE 3000
CMD ["npm","start"]
