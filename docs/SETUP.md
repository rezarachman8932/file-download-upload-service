# Quick Setup Guide

## Local Development

1. **Install dependencies**
   ```bash
   npm install
   ```

2. **Start the server**
   ```bash
   npm run dev
   ```

3. **Test it works**
   ```bash
   ./test-upload.sh
   ```
   
   Or manually:
   ```bash
   curl http://localhost:3000/api/health
   curl -X POST http://localhost:3000/api/upload/single -F "file=@README.md"
   ```

## Configuration

- `.env` - Local development (auth disabled, debug logging)
- `.env.production` - Production template (auth enabled, secure settings)

## Production Deployment

1. **Copy production template**
   ```bash
   cp .env.production .env
   ```

2. **Generate strong API keys**
   ```bash
   openssl rand -hex 32
   ```
   Add to `API_KEYS` in `.env`

3. **Update settings**
   - Set `CORS_ORIGIN` to your frontend domain
   - Set `REDIS_URL` if running multiple instances
   - Configure `ENABLE_VIRUS_SCAN=true` if ClamAV is installed

4. **Start**
   ```bash
   npm start
   ```

## Security Checklist

- ✅ Authentication enabled (`AUTH_DISABLED=false`)
- ✅ Strong API keys generated
- ✅ CORS restricted to your domain
- ✅ Rate limiting enabled
- ✅ Helmet security headers
- ✅ File type validation
- ✅ File size limits enforced
- ⚠️ Virus scanning (optional, requires ClamAV)
- ⚠️ HTTPS (configure at load balancer/nginx)

## What Was Fixed

1. **Middleware order** - Body parsers now skip multipart requests so multer can handle them
2. **Authentication** - All protected routes now have auth middleware in correct order
3. **Production ready** - Separate configs for dev and production
4. **Security** - All upload endpoints properly protected

## Testing

Run automated tests:
```bash
npm test
```

Manual testing with demo page:
```bash
# Open demo.html in browser while server is running
open demo.html
```
