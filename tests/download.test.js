'use strict';

const request = require('supertest');
const path = require('path');
const fs = require('fs').promises;
const { app, bootstrap } = require('../src/server');

let server, uploadService, downloadService;

beforeAll(async () => {
  process.env.AUTH_DISABLED = 'true';
  process.env.USE_S3_STORAGE = 'false';
  process.env.UPLOAD_DIR = './uploads';
  
  const services = await bootstrap();
  server = services.server;
  uploadService = services.uploadService;
  downloadService = services.downloadService;
});

afterAll(async () => {
  if (server) {
    await new Promise(resolve => server.close(resolve));
  }
});

describe('Download API', () => {
  let testFileKey;

  beforeAll(async () => {
    // Upload a test file first
    const testFilePath = path.join(__dirname, 'fixtures', 'test.txt');
    const response = await request(app)
      .post('/api/upload/single')
      .attach('file', testFilePath);

    expect(response.status).toBe(201);
    
    // Extract file key from finalPath
    const finalPath = response.body.data.finalPath;
    const category = response.body.data.category;
    const filename = path.basename(finalPath);
    testFileKey = `${category}/${filename}`;
  });

  describe('GET /api/download/:category/:filename', () => {
    it('should download a file successfully', async () => {
      const [category, filename] = testFileKey.split('/');
      
      const response = await request(app)
        .get(`/api/download/${category}/${filename}`);

      expect(response.status).toBe(200);
      expect(response.headers['content-type']).toBe('application/octet-stream');
      expect(response.headers['accept-ranges']).toBe('bytes');
    });

    it('should support range requests (partial download)', async () => {
      const [category, filename] = testFileKey.split('/');
      
      const response = await request(app)
        .get(`/api/download/${category}/${filename}`)
        .set('Range', 'bytes=0-99');

      expect(response.status).toBe(206);
      expect(response.headers['content-range']).toMatch(/^bytes 0-99\/\d+$/);
    });

    it('should return 404 for non-existent file', async () => {
      const response = await request(app)
        .get('/api/download/image/nonexistent.jpg');

      expect(response.status).toBe(404);
      expect(response.body.success).toBe(false);
    });

    it('should reject path traversal attempts', async () => {
      const response = await request(app)
        .get('/api/download/../../../etc/passwd');

      expect(response.status).toBe(400);
      expect(response.body.error).toMatch(/invalid/i);
    });

    it('should reject invalid category', async () => {
      const response = await request(app)
        .get('/api/download/invalid_category/file.txt');

      expect(response.status).toBe(400);
      expect(response.body.error).toMatch(/category/i);
    });
  });

  describe('GET /api/download/info/:category/:filename', () => {
    it('should return file metadata', async () => {
      const [category, filename] = testFileKey.split('/');
      
      const response = await request(app)
        .get(`/api/download/info/${category}/${filename}`);

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.data).toHaveProperty('fileKey');
      expect(response.body.data).toHaveProperty('size');
      expect(response.body.data).toHaveProperty('available', true);
    });

    it('should return 404 for non-existent file', async () => {
      const response = await request(app)
        .get('/api/download/info/image/nonexistent.jpg');

      expect(response.status).toBe(404);
    });
  });

  describe('Authentication', () => {
    beforeAll(() => {
      process.env.AUTH_DISABLED = 'false';
      process.env.API_KEYS = 'test-key-123';
    });

    afterAll(() => {
      process.env.AUTH_DISABLED = 'true';
    });

    it('should require authentication when enabled', async () => {
      const [category, filename] = testFileKey.split('/');
      
      const response = await request(app)
        .get(`/api/download/${category}/${filename}`);

      expect(response.status).toBe(401);
    });

    it('should accept valid API key', async () => {
      const [category, filename] = testFileKey.split('/');
      
      const response = await request(app)
        .get(`/api/download/${category}/${filename}`)
        .set('Authorization', 'Bearer test-key-123');

      expect(response.status).toBe(200);
    });
  });
});
