FROM node:22-alpine

WORKDIR /app

# Copy the unified gateway and the zero-dependency APIs it mounts
COPY ["showcase-backend/", "./showcase-backend/"]
COPY ["07 - BookingApi/src/", "./07 - BookingApi/src/"]
COPY ["07 - BookingApi/package.json", "./07 - BookingApi/package.json"]
COPY ["08 - InventoryApi/src/", "./08 - InventoryApi/src/"]
COPY ["08 - InventoryApi/package.json", "./08 - InventoryApi/package.json"]
COPY ["09 - TaskApi/src/", "./09 - TaskApi/src/"]
COPY ["09 - TaskApi/package.json", "./09 - TaskApi/package.json"]
COPY ["10 - QuoteApi/src/", "./10 - QuoteApi/src/"]
COPY ["10 - QuoteApi/package.json", "./10 - QuoteApi/package.json"]
COPY ["11 - HireApi/src/", "./11 - HireApi/src/"]
COPY ["11 - HireApi/package.json", "./11 - HireApi/package.json"]
COPY ["12 - PetBoardingApi/src/", "./12 - PetBoardingApi/src/"]
COPY ["12 - PetBoardingApi/package.json", "./12 - PetBoardingApi/package.json"]

RUN mkdir -p /tmp/nodejs-showcase-data && chown -R node:node /app /tmp/nodejs-showcase-data
USER node

ENV NODE_ENV=production \
    PORT=8080 \
    SHOWCASE_DATA_DIR=/tmp/nodejs-showcase-data

EXPOSE 8080
CMD ["node", "showcase-backend/server.js"]
