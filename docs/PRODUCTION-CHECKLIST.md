# Production Deployment Checklist

## Pre-Deployment

### 1. Environment Configuration
- [ ] Copy `.env.production` to `.env`
- [ ] Generate strong API keys: `openssl rand -hex 32`
- [ ] Set `API_KEYS` with generated keys
- [ ] Set `AUTH_DISABLED=false`
- [ ] Set `NODE_ENV=production`
- [ ] Set `LOG_LEVEL=info` or `warn`
- [ ] Set `CORS_ORIGIN` to your exact frontend domain (e.g., `https://app.example.com`)

### 2. Redis (Multi-Instance Only)
- [ ] Deploy Redis instance
- [ ] Set `REDIS_URL=redis://your-redis-host:6379`
- [ ] Test Redis connection
- [ ] Configure Redis persistence (AOF or RDB)
- [ ] Set up Redis monitoring

### 3. Storage
- [ ] Ensure `UPLOAD_DIR` has sufficient disk space
- [ ] Set up disk usage monitoring and alerts
- [ ] Configure backup strategy for uploaded files
- [ ] Consider using S3/GCS for production storage (see S3 integration in code)

### 4. Security
- [ ] Enable HTTPS (at load balancer or nginx)
- [ ] Review and restrict `CORS_ORIGIN`
- [ ] Enable virus scanning if possible:
  - [ ] Install ClamAV: `apt-get install clamav clamav-daemon`
  - [ ] Update virus definitions: `freshclam`
  - [ ] Set `ENABLE_VIRUS_SCAN=true`
  - [ ] Set `VIRUS_SCAN_REQUIRED=true`
- [ ] Review rate limits (`RATE_LIMIT_MAX_REQUESTS`)
- [ ] Review file size limits (`MAX_FILE_SIZE`)
- [ ] Review allowed MIME types in `src/upload-service.js`

### 5. Monitoring & Logging
- [ ] Set up log aggregation (CloudWatch, Datadog, Loki, etc.)
- [ ] Configure structured JSON logging (automatic in production mode)
- [ ] Set up uptime monitoring
- [ ] Configure alerts for:
  - [ ] High error rates
  - [ ] Disk space usage > 80%
  - [ ] High memory usage
  - [ ] Rate limit violations
  - [ ] Failed virus scans

### 6. Testing
- [ ] Run automated tests: `npm test`
- [ ] Test with production config locally
- [ ] Test authentication with API keys
- [ ] Test rate limiting
- [ ] Test file type validation
- [ ] Test file size limits
- [ ] Load test with expected traffic

## Deployment

### Option A: Docker (Recommended)
```bash
# 1. Build image
docker compose build

# 2. Start services (includes Redis)
docker compose up -d

# 3. Verify
docker compose logs -f upload-service
curl https://your-domain.com/api/health
```

### Option B: Bare Metal / VM
```bash
# 1. Install dependencies
npm ci --production

# 2. Start with process manager (PM2)
npm install -g pm2
pm2 start src/server.js --name upload-service -i max

# 3. Configure PM2 to start on boot
pm2 startup
pm2 save

# 4. Verify
pm2 status
curl http://localhost:3000/api/health
```

### Option C: Kubernetes
```bash
# See k8s/ directory for manifests (if available)
# Or create your own deployment, service, and ingress
```

## Post-Deployment

### 1. Smoke Tests
- [ ] Health endpoint returns 200: `curl https://your-domain.com/api/health`
- [ ] Upload without auth returns 401
- [ ] Upload with valid API key succeeds
- [ ] Invalid file type is rejected
- [ ] File size limit is enforced
- [ ] Rate limiting works after 100 requests

### 2. Monitoring Setup
- [ ] Verify logs are being collected
- [ ] Verify metrics are being reported
- [ ] Test alert notifications
- [ ] Set up dashboard for key metrics

### 3. Documentation
- [ ] Document API keys and where they're stored
- [ ] Document deployment process
- [ ] Document rollback procedure
- [ ] Share API documentation with frontend team

## Maintenance

### Regular Tasks
- [ ] Monitor disk usage weekly
- [ ] Review error logs weekly
- [ ] Update ClamAV virus definitions daily (automatic with `freshclam`)
- [ ] Review and rotate API keys quarterly
- [ ] Update dependencies monthly: `npm audit fix`
- [ ] Test backup restoration quarterly

### Scaling Considerations
- [ ] If traffic increases, deploy multiple instances behind load balancer
- [ ] Ensure Redis is configured for multi-instance deployments
- [ ] Consider moving to S3/GCS for file storage
- [ ] Consider CDN for serving uploaded files
- [ ] Monitor and adjust rate limits as needed

## Rollback Plan

If issues occur:

```bash
# Docker
docker compose down
docker compose -f docker-compose.yml -f docker-compose.previous.yml up -d

# PM2
pm2 stop upload-service
# Deploy previous version
pm2 restart upload-service

# Verify
curl https://your-domain.com/api/health
```

## Security Incident Response

If security issue detected:

1. [ ] Immediately rotate all API keys
2. [ ] Review access logs for suspicious activity
3. [ ] Check uploaded files for malware
4. [ ] Update frontend with new API keys
5. [ ] Investigate root cause
6. [ ] Apply security patches
7. [ ] Document incident and response

## Support Contacts

- **Infrastructure**: [Your team contact]
- **Security**: [Security team contact]
- **On-call**: [On-call rotation]

---

**Last Updated**: 2026-03-01
**Reviewed By**: [Your name]
