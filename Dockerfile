FROM node:20-alpine
WORKDIR /app
COPY tick.js package.json ./
COPY public ./public
ENV PORT=4321
EXPOSE 4321
CMD ["sh","-c","node tick.js serve --port ${PORT}"]
