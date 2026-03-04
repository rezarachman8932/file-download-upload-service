# File Upload Service v2.0

Production-ready file upload and download service for Node.js. Supports single, batch, and resumable chunked uploads with WebSocket progress, plus secure downloads with S3 presigned URLs, authentication, rate limiting, virus scanning, and Redis-backed session state.

---

## Table of Contents

1. [Limits & Capabilities](#1-limits--capabilities)
2. [File Type Support](#2-file-type-support)
3. [Architecture](#3-architecture)
4. [Setup Guide](#4-setup-guide)
   - [Option A: Docker (recommended)](#option-a-docker-recommended)
   - [Option B: Bare metal / local](#option-b-bare-metal--local)
   - [Environment variables](#environment-variables)
5. [API Reference](#5-api-reference)
   - [Upload APIs](#upload-apis)
   - [Download APIs](#download-apis)
6. [Client Library](#6-client-library)
7. [Test Guide](#7-test-guide)
8. [Production Checklist](#8-production-checklist)

---

## 1. Limits & Capabilities

| Capability | Default | Env var to change |
|---|---|---|
| Max file size (single / batch) | **100 MB** | `MAX_FILE_SIZE` (bytes) |
| Max files per batch | **10** | `MAX_FILES` |
| Chunk size | **5 MB** | `CHUNK_SIZE` (bytes) |
| Max chunked file size | **No hard limit** (disk-bound) | — |
| Rate limit | **100 req / 15 min / IP** | `RATE_LIMIT_MAX_REQUESTS` |
| Session TTL (chunked) | **1 hour** | `CHUNK_SESSION_TTL_SEC` |

For files over 100 MB, always use the **chunked upload API** which supports:
- Resume after network drop (re-send only missing chunks)
- Per-chunk retry with exponential back-off
- No file size ceiling beyond available disk / object storage

---

## 2. File Type Support

| Category | Formats | Notes |
|---|---|---|
| Image | JPEG, PNG, GIF, WebP, SVG, TIFF, BMP | SVG: sanitize before serving (XSS risk) |
| Video | MP4, MOV, AVI, WebM, MKV, MPEG | Use chunked upload for anything > 50 MB |
| Audio | MP3, WAV, OGG, AAC, FLAC | — |
| Document | PDF, DOCX, DOC, PPTX, PPT, ODT | — |
| Spreadsheet | CSV, XLS, XLSX, ODS | Validate structure before processing |
| Archive | ZIP, TAR, GZ, 7Z, RAR, BZ2 | Enable virus scan; check for zip-slip |
| Text | TXT, HTML, XML, JSON, Markdown | — |
| Executables | `.exe`, `.sh`, `.bat`, `.ps1` | **Blocked** — intentional security policy |

To add a new MIME type: edit `allowedMimeTypes` in `src/upload-service.js`.

---

## 3. Architecture

```
Client
  │  HTTP multipart (single / batch)
  │  HTTP chunked sequence (large files)
  │  WebSocket (real-time progress)
  ▼
┌──────────────────────────────────────────┐
│  Express Server  (src/server.js)         │
│  ┌──────────────┐  ┌──────────────────┐  │
│  │  Auth        │  │  Rate Limiter    │  │
│  │  middleware  │  │  (per IP)        │  │
│  └──────────────┘  └──────────────────┘  │
│  ┌──────────────────────────────────┐    │
│  │  Upload Routes (src/upload-routes│    │
│  │  .js)                            │    │
│  └──────────────┬───────────────────┘    │
│                 │                        │
│  ┌──────────────▼───────────────────┐    │
│  │  UploadService  (EventEmitter)   │    │
│  │  • Multer disk storage           │    │
│  │  • Virus scan (ClamAV optional)  │    │
│  │  • File move / chunk merge       │    │
│  │  • Emits events → Socket.IO      │    │
│  └──────────────────────────────────┘    │
│                                          │
│  ┌─────────────┐  ┌───────────────────┐  │
│  │ ChunkStore  │  │  pino logger      │  │
│  │ Redis / Mem │  │  structured JSON  │  │
│  └─────────────┘  └───────────────────┘  │
└──────────────────────────────────────────┘
         │
    ┌────▼─────┐     ┌────────────────────┐
    │  Redis   │     │  uploads/          │
    │ (session │     │  ├─ image/         │
    │  state)  │     │  ├─ video/         │
    └──────────┘     │  ├─ document/      │
                     │  └─ temp/          │
                     └────────────────────┘
```

---

## 4. Setup Guide

### Option A: Docker (recommended)

**Prerequisites:** Docker Desktop or Docker Engine + Compose plugin.

```bash
# 1. Clone / copy the project
git clone <your-repo> upload-service
cd upload-service

# 2. Create your .env file
cp .env.example .env
# Edit .env — at minimum set API_KEYS and CORS_ORIGIN

# 3. Start (builds image, starts Redis automatically)
docker compose up -d

# 4. Verify it's healthy
curl http://localhost:3000/api/health
# → { "status": "ok", ... }

# View live logs
docker compose logs -f upload-service
```

**Development mode** (hot-reload, auth disabled, verbose logging):
```bash
docker compose -f docker-compose.yml -f docker-compose.dev.yml up
```

**Rebuild after code changes:**
```bash
docker compose build --no-cache && docker compose up -d
```

---

### Option B: Bare metal / local

**Prerequisites:** Node.js ≥ 18, npm ≥ 9.

```bash
# 1. Install dependencies
npm install

# 2. Configure environment
cp .env.example .env
# Edit .env — see "Environment variables" table below

# 3. (Optional) Start Redis for multi-instance session state
#    Skip if running a single process — falls back to in-memory automatically
docker run -d --name upload-redis -p 6379:6379 redis:7-alpine

# 4. Start
npm start          # production
npm run dev        # development with nodemon (auto-restart on file change)

# 5. Verify
curl http://localhost:3000/api/health
```

---

### Environment variables

Copy `.env.example` to `.env` and adjust. All values are optional — defaults are shown.

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3000` | Server port |
| `HOST` | `0.0.0.0` | Bind address |
| `NODE_ENV` | `development` | `production` enables JSON logs |
| `LOG_LEVEL` | `info` (prod) / `debug` (dev) | trace/debug/info/warn/error |
| `API_KEYS` | _(empty)_ | Comma-separated valid keys |
| `AUTH_DISABLED` | `false` | Set `true` for local dev only |
| `CORS_ORIGIN` | `*` | Frontend origin, e.g. `https://app.example.com` |
| `MAX_FILE_SIZE` | `104857600` | 100 MB in bytes |
| `MAX_FILES` | `10` | Max files per batch |
| `CHUNK_SIZE` | `5242880` | 5 MB chunk size |
| `UPLOAD_DIR` | `./uploads` | Final file destination |
| `TEMP_DIR` | `./uploads/temp` | In-progress storage |
| `MAX_RETRIES` | `3` | Server-side retry attempts |
| `RETRY_DELAY_MS` | `1000` | Base retry delay (exponential back-off) |
| `CLEANUP_INTERVAL_HOURS` | `1` | How often cleanup runs |
| `CLEANUP_OLDER_THAN_HOURS` | `24` | Remove temp files older than N hours |
| `CHUNK_SESSION_TTL_SEC` | `3600` | Chunked session lifetime (1 hour) |
| `RATE_LIMIT_WINDOW_MS` | `900000` | Rate limit window (15 min) |
| `RATE_LIMIT_MAX_REQUESTS` | `100` | Requests per window per IP |
| `RATE_LIMIT_MAX_INITS` | `30` | Chunked init requests per window |
| `RATE_LIMIT_MAX_DOWNLOADS` | `200` | Download requests per window per IP |
| `REDIS_URL` | _(empty)_ | Redis connection string, e.g. `redis://localhost:6379` |
| `ENABLE_VIRUS_SCAN` | `false` | Enable ClamAV scanning |
| `VIRUS_SCAN_REQUIRED` | `false` | Hard-fail if ClamAV is unavailable |
| `CLAMAV_SOCKET` | `/var/run/clamav/clamd.ctl` | ClamAV daemon socket path |
| `PRESIGNED_URL_EXPIRY` | `3600` | S3 presigned URL expiry in seconds |
| `MAX_DOWNLOAD_SIZE` | `524288000` | Max download size (500 MB) |

---

## 5. API Reference

All upload endpoints require authentication unless `AUTH_DISABLED=true`.

**Authentication:**
```
Authorization: Bearer <api-key>
# or
X-API-Key: <api-key>
```

---

### Upload APIs

#### GET /api/health
No auth required.

```bash
curl http://localhost:3000/api/health
```
```json
{ "status": "ok", "limits": { "maxFileSizeMB": 100, "maxFiles": 10 } }
```

---

### POST /api/upload/single
Upload one file.

```bash
curl -X POST http://localhost:3000/api/upload/single \
  -H "Authorization: Bearer your-api-key" \
  -F "file=@/path/to/document.pdf"
```
```json
{
  "success": true,
  "data": {
    "uploadId": "abc123",
    "originalName": "document.pdf",
    "mimetype": "application/pdf",
    "size": 204800,
    "category": "document",
    "finalPath": "./uploads/document/...",
    "status": "completed"
  }
}
```

---

### POST /api/upload/batch
Upload up to `MAX_FILES` files in one request.

```bash
curl -X POST http://localhost:3000/api/upload/batch \
  -H "Authorization: Bearer your-api-key" \
  -F "files=@photo1.jpg" \
  -F "files=@photo2.png" \
  -F "files=@report.pdf"
```
```json
{
  "success": true,
  "data": {
    "uploadId": "xyz789",
    "total": 3,
    "successful": [ { "originalName": "photo1.jpg", "status": "completed" } ],
    "failed": [],
    "duration": 142
  }
}
```

---

### Chunked upload (3-step)

#### Step 1 — Initialize
```bash
curl -X POST http://localhost:3000/api/upload/chunked/init \
  -H "Authorization: Bearer your-api-key" \
  -H "Content-Type: application/json" \
  -d '{ "filename": "video.mp4", "fileSize": 524288000, "mimeType": "video/mp4", "totalChunks": 100 }'
```
```json
{ "success": true, "data": { "uploadId": "a1b2c3d4..." } }
```

#### Step 2 — Upload each chunk
```bash
# Repeat for chunkIndex 0, 1, 2 … totalChunks-1
curl -X POST http://localhost:3000/api/upload/chunked/a1b2c3d4/chunk/0 \
  -H "Authorization: Bearer your-api-key" \
  -F "chunk=@chunk_0.bin"
```

#### Step 2b — Resume (check which chunks are missing)
```bash
curl http://localhost:3000/api/upload/chunked/a1b2c3d4/status \
  -H "Authorization: Bearer your-api-key"
```
```json
{
  "data": {
    "uploadedChunks": 47, "totalChunks": 100,
    "missingChunks": [47, 48, 49, ...],
    "progress": "47.0%"
  }
}
```

#### Step 3 — Complete
```bash
curl -X POST http://localhost:3000/api/upload/chunked/a1b2c3d4/complete \
  -H "Authorization: Bearer your-api-key"
```
```json
{ "success": true, "data": { "status": "completed", "fileSize": 524288000 } }
```

---

### GET /api/upload/status/:uploadId
Returns active upload state for in-progress single/batch uploads.

---

### Download APIs

For detailed documentation, see [DOWNLOAD-API.md](./DOWNLOAD-API.md).

#### GET /api/download/:category/:filename
Download a file. Returns presigned URL (S3 mode) or streams file (local mode).

```bash
curl -H "Authorization: Bearer your-key" \
  http://localhost:3000/api/download/image/1234-photo.jpg
```

**Query parameters:**
- `inline=true` - Display inline instead of download
- `expiresIn=3600` - Presigned URL expiry in seconds (S3 only)

**S3 mode response:**
```json
{
  "success": true,
  "data": {
    "url": "https://bucket.s3.amazonaws.com/...",
    "expiresIn": 3600,
    "expiresAt": "2026-03-02T18:41:40.571Z"
  }
}
```

**Local mode:** Streams file with `Content-Disposition` header.

**Range requests (local mode):**
```bash
curl -H "Range: bytes=0-1023" \
  -H "Authorization: Bearer your-key" \
  http://localhost:3000/api/download/video/movie.mp4
```

#### GET /api/download/info/:category/:filename
Get file metadata without downloading.

```bash
curl -H "Authorization: Bearer your-key" \
  http://localhost:3000/api/download/info/image/1234-photo.jpg
```

```json
{
  "success": true,
  "data": {
    "fileKey": "image/1234-photo.jpg",
    "size": 2048576,
    "modified": "2026-03-02T10:30:00.000Z",
    "available": true
  }
}
```

---

## 6. Client Library

### Upload Client

Include `upload-client.js` in your frontend or Node.js app.

```js
const client = new UploadClient({
  apiUrl:  'https://uploads.example.com/api',
  apiKey:  'your-api-key',
  chunkSize: 5 * 1024 * 1024, // 5 MB
});

// Single file
const input = document.querySelector('input[type="file"]');
await client.uploadSingle(input.files[0], {
  onProgress: ({ progress }) => console.log(`${progress.toFixed(0)}%`),
  onError:    (err) => console.error(err),
});

// Batch
await client.uploadBatch(Array.from(input.files), {
  onProgress: (p) => console.log(p),
});

// Chunked (large file)
await client.uploadChunked(input.files[0], {
  onStart:    ({ uploadId }) => localStorage.setItem('uploadId', uploadId),
  onProgress: ({ progress, chunkIndex, totalChunks }) =>
    console.log(`Chunk ${chunkIndex}/${totalChunks} — ${progress.toFixed(1)}%`),
  onError:    ({ error, uploadId }) => console.error(error),
});

// Resume interrupted chunked upload
await client.uploadChunked(file, {
  resume:   true,
  uploadId: localStorage.getItem('uploadId'),
});

// Real-time WebSocket progress
const client = new UploadClient({ enableWebSocket: true });
client.subscribeToUpload(uploadId, {
  onFileComplete: (data) => console.log('Done:', data),
});
```

### Download Client

Include `download-client.js` in your frontend or Node.js app.

```javascript
const downloadClient = new DownloadClient({
  apiUrl: 'https://api.example.com/api',
  apiKey: 'your-api-key',
});

// Download with progress
const blob = await downloadClient.download('image/1234-photo.jpg', {
  onProgress: ({ loaded, total, progress }) => {
    console.log(`${progress.toFixed(1)}% (${loaded}/${total} bytes)`);
  },
  saveAs: 'my-photo.jpg', // Browser: trigger download
});

// Resume download (range request)
const blob = await downloadClient.downloadWithResume('video/movie.mp4', {
  startByte: 1048576, // Resume from 1 MB
  onProgress: ({ loaded, total, progress }) => {
    console.log(`Resumed: ${progress.toFixed(1)}%`);
  },
});

// Batch download
const results = await downloadClient.downloadBatch([
  'image/photo1.jpg',
  'image/photo2.jpg',
  'document/report.pdf',
], {
  concurrency: 3,
  onProgress: ({ fileKey, progress, completed, total }) => {
    console.log(`${fileKey}: ${progress.toFixed(1)}%`);
  },
});

// Get file info
const info = await downloadClient.getFileInfo('image/photo.jpg');
console.log(`Size: ${info.size} bytes`);
```

---

## 7. Test Guide

### Install test dependencies

```bash
npm install   # also installs devDependencies (jest, supertest)
```

### Run tests

```bash
# Run all tests once
npm test

# Watch mode (re-runs on file change — great during development)
npm run test:watch

# With coverage report
npm run test:coverage
```

Coverage report is written to `./coverage/lcov-report/index.html` — open in browser.

### What the tests cover

| Test | What it verifies |
|---|---|
| Health endpoint | Returns 200 with limits info |
| Single upload — valid file | 201, correct metadata in response |
| Single upload — JPEG | Binary file upload works |
| Single upload — invalid type | Rejected with 4xx |
| Single upload — no file | Returns 400 |
| Batch — multiple files | All files processed, results array |
| Batch — empty | 400 |
| Batch — exceeds MAX_FILES | Rejected (400/413) |
| Chunked — init | 201, returns uploadId |
| Chunked — init invalid type | 400 |
| Chunked — upload chunks | Each chunk acknowledged |
| Chunked — idempotent re-send | Returns 200, no duplicate stored |
| Chunked — status | Correct progress / missingChunks |
| Chunked — complete | Merged file created |
| Chunked — unknown uploadId | 404 |
| Chunked — out-of-range index | 400 |
| Unknown endpoint | 404 |

### Manual testing with curl

```bash
# Start in dev mode (auth disabled)
AUTH_DISABLED=true npm run dev

# Single upload
curl -X POST http://localhost:3000/api/upload/single -F "file=@README.md"

# Batch
curl -X POST http://localhost:3000/api/upload/batch \
  -F "files=@README.md" -F "files=@package.json"

# Chunked — split a file into 1 MB pieces and upload
split -b 1048576 ./large-file.bin chunk_
for i in chunk_*; do
  INDEX=${i##chunk_}
  curl -X POST http://localhost:3000/api/upload/chunked/$UPLOAD_ID/chunk/$((10#$INDEX)) -F "chunk=@$i"
done
```

### Manual testing with the demo page

Open `demo.html` in a browser while the server is running. It uses `UploadClient` directly and shows real-time progress for all three upload modes.

### Testing authentication

```bash
# Start with auth enabled
API_KEYS=secret123 AUTH_DISABLED=false npm start

# Should fail (no key)
curl -X POST http://localhost:3000/api/upload/single -F "file=@README.md"
# → 401 Missing authentication

# Should succeed
curl -X POST http://localhost:3000/api/upload/single \
  -H "Authorization: Bearer secret123" \
  -F "file=@README.md"
```

### Testing rate limiting

```bash
# Hammer the endpoint to trigger 429
for i in $(seq 1 120); do
  curl -s -o /dev/null -w "%{http_code}\n" \
    -X POST http://localhost:3000/api/upload/single -F "file=@README.md"
done
# After 100 requests: 429 Too Many Requests
```

---

## 8. Production Checklist

**Security**
- [ ] Set `API_KEYS` with strong random values (`openssl rand -hex 32`)
- [ ] Set `AUTH_DISABLED=false` (it is false by default)
- [ ] Set `CORS_ORIGIN` to your exact frontend domain
- [ ] Enable virus scanning: install ClamAV, set `ENABLE_VIRUS_SCAN=true`
- [ ] Serve uploaded files via nginx / CDN — never through this Express process
- [ ] Enable HTTPS (terminate at load balancer or nginx)

**Scale & reliability**
- [ ] Set `REDIS_URL` for multi-instance deployments
- [ ] Mount `UPLOAD_DIR` on shared storage (NFS, EFS, GCS Fuse) if running multiple instances
- [ ] Consider streaming directly to S3/GCS using `multer-s3` to avoid local disk dependency
- [ ] Set `NODE_ENV=production` for JSON-structured logs
- [ ] Point logs to a log aggregator (CloudWatch, Datadog, Loki)

**Operations**
- [ ] Monitor disk usage on `UPLOAD_DIR` — set alerts before it fills
- [ ] Set `CLEANUP_OLDER_THAN_HOURS` appropriate to your retention policy
- [ ] Add a backup / lifecycle policy on the storage bucket
- [ ] Test restore from backup before going live
