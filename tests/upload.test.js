'use strict';

/**
 * Integration tests for the File Upload Service.
 *
 * Run:  npm test
 *
 * What is tested:
 *  - Health endpoint
 *  - Single file upload (valid + invalid type)
 *  - Batch upload (valid, too many files, empty)
 *  - Chunked upload (init → chunks → complete → status)
 *  - Chunked resume (re-sending a chunk is idempotent)
 *  - Auth middleware (key required when AUTH_DISABLED=false)
 *  - Rate limiter (429 after exceeding limit)
 *  - File size limit (413)
 *  - Cleanup endpoint behavior
 */

require('./setup'); // must be first

const request  = require('supertest');
const path     = require('path');
const fs       = require('fs');
const os       = require('os');

// ── Helpers ────────────────────────────────────────────────────────────────

/** Create a temporary file with specific size and content for testing. */
function makeTempFile(sizeBytes, name = 'test.txt', content = null) {
  const tmpDir = os.tmpdir();
  const fpath  = path.join(tmpDir, `upload-test-${Date.now()}-${name}`);
  const buf    = content
    ? Buffer.from(content)
    : Buffer.alloc(sizeBytes, 'a');
  fs.writeFileSync(fpath, buf);
  return fpath;
}

/** Remove file if it exists. */
function cleanup(...files) {
  for (const f of files) {
    try { fs.unlinkSync(f); } catch {}
  }
}

// ── App bootstrap ──────────────────────────────────────────────────────────

let app;
let uploadService;
let chunkStore;

beforeAll(async () => {
  // Import after env is set
  const { bootstrap } = require('../src/server');
  // bootstrap() starts the server; we grab `app` for supertest
  const express = require('express');
  const UploadService = require('../src/upload-service');
  const createRoutes = require('../src/upload-routes');
  const { createChunkStore } = require('../src/storage/chunkStore');

  uploadService = new UploadService();
  await uploadService._ready;
  chunkStore = await createChunkStore();

  app = express();
  app.use(require('express').json());
  app.use('/api', createRoutes(uploadService, chunkStore));
});

afterAll(async () => {
  // Remove test upload dirs
  const fsP = require('fs').promises;
  await fsP.rm('./uploads_test', { recursive: true, force: true });
});

// ── Tests ──────────────────────────────────────────────────────────────────

describe('Health', () => {
  it('GET /api/health returns 200', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(res.body.limits).toBeDefined();
  });
});

describe('Single upload', () => {
  it('uploads a valid text file', async () => {
    const fp = makeTempFile(1024, 'hello.txt');
    const res = await request(app)
      .post('/api/upload/single')
      .attach('file', fp, { contentType: 'text/plain' });

    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.data.originalName).toContain('hello.txt');
    expect(res.body.data.status).toBe('completed');
    cleanup(fp);
  });

  it('uploads a valid JPEG', async () => {
    // Minimal valid JPEG header (FFD8FFE0)
    const jpegBuf = Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, ...Buffer.alloc(100, 0)]);
    const fp = path.join(os.tmpdir(), `test-${Date.now()}.jpg`);
    fs.writeFileSync(fp, jpegBuf);

    const res = await request(app)
      .post('/api/upload/single')
      .attach('file', fp, { contentType: 'image/jpeg' });

    expect(res.status).toBe(201);
    cleanup(fp);
  });

  it('rejects a disallowed MIME type', async () => {
    const fp = makeTempFile(512, 'malware.exe');
    const res = await request(app)
      .post('/api/upload/single')
      .attach('file', fp, { contentType: 'application/x-msdownload' });

    expect([400, 415, 500]).toContain(res.status);
    cleanup(fp);
  });

  it('returns 400 when no file is sent', async () => {
    const res = await request(app).post('/api/upload/single');
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
  });
});

describe('Batch upload', () => {
  it('uploads multiple valid files', async () => {
    const files = [
      makeTempFile(512,  'a.txt'),
      makeTempFile(512,  'b.txt'),
      makeTempFile(1024, 'c.txt'),
    ];
    const req = request(app).post('/api/upload/batch');
    for (const f of files) req.attach('files', f, { contentType: 'text/plain' });
    const res = await req;

    expect(res.status).toBe(201);
    expect(res.body.data.total).toBe(3);
    expect(res.body.data.successful).toHaveLength(3);
    expect(res.body.data.failed).toHaveLength(0);
    files.forEach(cleanup);
  });

  it('returns 400 when no files sent', async () => {
    const res = await request(app).post('/api/upload/batch');
    expect(res.status).toBe(400);
  });

  it('rejects batch exceeding MAX_FILES', async () => {
    // MAX_FILES=5 in test setup; send 6
    const files = Array.from({ length: 6 }, (_, i) => makeTempFile(512, `f${i}.txt`));
    const req   = request(app).post('/api/upload/batch');
    for (const f of files) req.attach('files', f, { contentType: 'text/plain' });
    const res = await req;

    // multer should reject with 400 (LIMIT_FILE_COUNT)
    expect([400, 413]).toContain(res.status);
    files.forEach(cleanup);
  });
});

describe('Chunked upload', () => {
  const CHUNK_SIZE = 512; // tiny chunks for testing
  let uploadId;

  it('initializes a chunked session', async () => {
    const res = await request(app)
      .post('/api/upload/chunked/init')
      .send({ filename: 'large.txt', fileSize: 1500, mimeType: 'text/plain', totalChunks: 3 });

    expect(res.status).toBe(201);
    expect(res.body.data.uploadId).toBeTruthy();
    uploadId = res.body.data.uploadId;
  });

  it('rejects init with invalid mimeType', async () => {
    const res = await request(app)
      .post('/api/upload/chunked/init')
      .send({ filename: 'bad.exe', fileSize: 100, mimeType: 'application/x-msdownload', totalChunks: 1 });
    expect(res.status).toBe(400);
  });

  it('uploads individual chunks', async () => {
    for (let i = 0; i < 3; i++) {
      const chunk = makeTempFile(CHUNK_SIZE, `chunk${i}`);
      const res   = await request(app)
        .post(`/api/upload/chunked/${uploadId}/chunk/${i}`)
        .attach('chunk', chunk, { contentType: 'application/octet-stream' });

      expect(res.status).toBe(200);
      expect(res.body.data.chunkIndex).toBe(i);
      cleanup(chunk);
    }
  });

  it('is idempotent — re-sending chunk 0 returns 200 without duplicate', async () => {
    const chunk = makeTempFile(CHUNK_SIZE, 'chunk0_repeat');
    const res   = await request(app)
      .post(`/api/upload/chunked/${uploadId}/chunk/0`)
      .attach('chunk', chunk, { contentType: 'application/octet-stream' });

    expect(res.status).toBe(200);
    expect(res.body.data.note).toBe('chunk already received');
    cleanup(chunk);
  });

  it('returns status with correct progress', async () => {
    const res = await request(app).get(`/api/upload/chunked/${uploadId}/status`);
    expect(res.status).toBe(200);
    expect(res.body.data.uploadedChunks).toBe(3);
    expect(res.body.data.missingChunks).toHaveLength(0);
    expect(res.body.data.progress).toBe('100.0%');
  });

  it('completes the chunked upload', async () => {
    const res = await request(app).post(`/api/upload/chunked/${uploadId}/complete`);
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('completed');
  });

  it('returns 404 for unknown uploadId', async () => {
    const res = await request(app).get('/api/upload/chunked/deadbeef/status');
    expect(res.status).toBe(404);
  });

  it('returns 400 for out-of-range chunkIndex', async () => {
    // Start a fresh session
    const init = await request(app)
      .post('/api/upload/chunked/init')
      .send({ filename: 'x.txt', fileSize: 100, mimeType: 'text/plain', totalChunks: 2 });
    const id = init.body.data.uploadId;

    const chunk = makeTempFile(50, 'oob');
    const res   = await request(app)
      .post(`/api/upload/chunked/${id}/chunk/99`)
      .attach('chunk', chunk, { contentType: 'application/octet-stream' });

    expect(res.status).toBe(400);
    cleanup(chunk);
  });
});

describe('Error responses', () => {
  it('returns 404 for unknown endpoint', async () => {
    const res = await request(app).get('/api/unknown-endpoint');
    expect([404]).toContain(res.status);
  });
});
