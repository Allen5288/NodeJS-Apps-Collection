# NodeJS-Apps-Collection

> **Live Interactive Showcase:** [allen5288.github.io/NodeJS-Apps-Collection](https://allen5288.github.io/NodeJS-Apps-Collection/) · **Main Portfolio:** [allen5288.github.io](https://allen5288.github.io/) · **Cloud Run Gateway:** [`showcase-backend/`](./showcase-backend/)

This repository contains a collection of backend projects implemented with Node.js and various frameworks. Each project resides in its own directory and demonstrates different backend development concepts, patterns, and technologies.

## Projects

### 1. [Movie System Management](./01-MovieSystemManagement/README.md)

A RESTful API system for managing movie information, categories, and user ratings with comprehensive CRUD operations.

**Tech Stack:** Express.js, MongoDB, Swagger, Winston Logger, Rate Limiting

### 2. [CMS (Content Management System)](./02%20-%20CMS/README.md)

A full-featured content management system with article management, user authentication, and image upload capabilities.

**Tech Stack:** Express.js, MongoDB, JWT Authentication, File Upload, CORS

### 3. [Social Post App - Sample Structure](./03%20-%20SocialPostApp%20-%20SampleStructure/README.md)

A social media application featuring user authentication, post management, comments, likes, hashtags, and serverless deployment support.
This is also a typical structure for MERN

**Tech Stack:** Express.js, MongoDB, JWT, Serverless Framework, Jest Testing, AWS Lambda

### 4. [Backend System with MySQL](./04%20-%20BackendSystemWithMySql/README.md)

A robust backend system demonstrating MySQL integration with user and product management, including advanced features like pagination, search, and stock management.

**Tech Stack:** Express.js, MySQL, Joi Validation, Connection Pooling, Docker Support

### 5. [Product Management API with PostgreSQL](./05%20-%20ProductManageWithPostgres/README.md)

RESTful product CRUD API with PostgreSQL, Helmet, Morgan, and CORS.

### 6. [Enterprise Serverless Application](./06%20-%20ServerlessFramworkExApp/README.md)

Layered TypeScript clean-architecture serverless app on AWS Lambda + DynamoDB + SQS/SNS.

### 7. [BookingApi](./07%20-%20BookingApi/README.md)

Zero-dependency `node:http` appointment booking API for a Sydney salon / clinic — free slots, JSON persistence, `x-api-key` auth, and unified safe error responses (`code`, `message`, `correlationId`).

### 8. [InventoryApi](./08%20-%20InventoryApi/README.md)

Stock ledger for Ponds & Pine homewares with audit trail, low-stock threshold alerts, webhook notifications, and live `/export.csv` download.

### 9. [TaskApi](./09%20-%20TaskApi/README.md)

Sole-trader electrician job list with strict `YYYY-MM-DD` calendar validation, priority sorting, and durable `fsync` atomic saves.

### 10. [QuoteApi](./10%20-%20QuoteApi/README.md)

Priced quotes for a Sydney sole-trader plumber: line items, GST 10% in integer cents, expiry dates, accept/decline state machine with expiry sweep, list filters with per-line breakdown, `GET /summary` pipeline totals, per-IP write rate limiting, `GET /export.csv` for the accountant, `x-api-key` auth on writes, and durable JSON persistence. Mounted in the showcase gateway at `/quotes/*`.

### 11. [HireApi](./11%20-%20HireApi/README.md)

Equipment hire bookings for a Sydney tool hire shop: hire dates counting pickup and return, daily rates and deposits in integer cents, GST on the hire charge only, one amount due at pickup, fleet availability with no double-booking, return/cancel moves with a late-return fee settled against the deposit, list filters, `GET /summary` for the counter, `GET /export.csv` for the accountant, per-IP write rate limiting, `x-api-key` auth on writes, and durable JSON persistence. Mounted in the showcase gateway at `/hire/*`.

### 12. [PetBoardingApi](./12%20-%20PetBoardingApi/README.md)

Pet boarding bookings for a Sydney pet-boarding business: pet and owner details, stays priced per night stayed (collection day not charged) with GST in integer cents, a fixed number of kennel places per night so the book cannot overfill, `GET /availability` before promising a place, a guarded check-in/check-out/cancel lifecycle where collection settles extra or unused nights at the booked rate and cancellations free places straight away, a care profile per booking (feeding and medication schedules, allergies, vet contact) with a daily care sheet checklist for the pets in the building, list filters (status, owner/pet substring, pet type, night stayed), a `GET /summary` front-desk picture (arrivals, collections, overdue pets, tonight's occupancy, places free for 7 nights), `GET /export.csv` for the accountant, per-IP write rate limiting, `x-api-key` auth on writes, and durable JSON persistence. Mounted in the showcase gateway at `/pet-boarding/*`.

### 13. [FoodTruckApi](./13%20-%20FoodTruckApi/README.md)

Menu and order queue for a Sydney food truck: GST-inclusive menu prices in integer cents, orders priced on the server from item and quantity only, a prep-time estimate from queue depth so the wait quoted at placement reflects the lunch rush, duplicate items merged, per-item and per-order quantity caps, a guarded `queued -> preparing -> ready -> collected` status flow (cancel only while queued), per-item sold-out/stock counts checked at placement, a `GET /summary` end-of-day read (takings, GST, best sellers, sold out), a `GET /orders.csv` export for the accountant, `x-api-key` auth on staff writes and staff reads, per-IP write rate limiting, and durable JSON persistence. Mounted in the showcase gateway at `/food-truck/*`.

### 14. [BikeRepairApi](./14%20-%20BikeRepairApi/README.md)

Repair jobs for a Sydney bike workshop: a GST-inclusive price board in integer cents, jobs priced on the server from catalogue ids with the lines snapshotted at drop-off, a deposit of half rounded up to the nearest dollar (waived under $50) with the balance due at pickup, bench-time estimates recorded per job, and durable JSON persistence. Day 1 of 5: price board, drop-off, job book. Day 2 adds the guarded status flow and a status list filter.

### Showcase Cloud Run Gateway ([`showcase-backend/`](./showcase-backend/))

Unified, zero-dependency Node 22 Cloud Run container (`us-central1`, scale-to-zero) that mounts `07 - BookingApi`, `08 - InventoryApi`, `09 - TaskApi`, `10 - QuoteApi`, `11 - HireApi`, `12 - PetBoardingApi`, and `13 - FoodTruckApi` directly alongside sandbox endpoints for `00`, `01`, `02`, and `05`.

<!-- Additional projects will be added here as the collection grows -->

## Features

- Each project is independent and demonstrates specific backend concepts
- Projects use various Node.js frameworks and libraries
- RESTful API implementations
- Database integrations
- Authentication and authorization patterns
- Testing examples

## Technology Stack

- Node.js
- Express.js, NestJS, and other frameworks
- MongoDB, PostgreSQL, and other databases
- Authentication libraries (JWT, Passport, etc.)
- Testing frameworks (Jest, Mocha, etc.)

## Getting Started

Each project has its own README with specific setup instructions. Generally, you can run a project with:

```bash
cd project-directory
npm install
npm start
```

## License

MIT

## Contributing

Feel free to contribute by creating new projects or improving existing ones. Please follow the repository structure and include proper documentation.
