# AWS Deployment Guide

## 1. Critical Environment Variables to Change

### Must Change Before Deployment:

```bash
# Generate strong API keys
API_KEYS=$(openssl rand -hex 32),$(openssl rand -hex 32)

# Set your actual frontend domain
CORS_ORIGIN=https://app.yourdomain.com

# AWS-specific paths (if using ECS/EKS)
UPLOAD_DIR=/tmp/uploads
TEMP_DIR=/tmp/uploads/temp

# Redis (ElastiCache)
REDIS_URL=redis://your-elasticache-endpoint.cache.amazonaws.com:6379

# S3 Configuration (add these new variables)
AWS_S3_BUCKET=your-upload-bucket-name
AWS_REGION=us-east-1
AWS_ACCESS_KEY_ID=your-access-key
AWS_SECRET_ACCESS_KEY=your-secret-key
USE_S3_STORAGE=true
```

### Should Review:
- `NODE_ENV=production` ✓ (already set)
- `AUTH_DISABLED=false` ✓ (already set)
- `ENABLE_VIRUS_SCAN=true` (if you install ClamAV in container)
- `LOG_LEVEL=info` or `warn`

### Can Keep Defaults:
- Rate limiting settings
- Cleanup intervals
- Chunk sizes

---

## 2. AWS Architecture Recommendations

### Option A: ECS Fargate (Recommended)
```
┌─────────────────────────────────────────────────┐
│ CloudFront (CDN)                                │
│   ↓                                             │
│ ALB (Application Load Balancer)                 │
│   ↓                                             │
│ ECS Fargate Service (2+ tasks)                  │
│   ├─ Task 1: upload-service container           │
│   └─ Task 2: upload-service container           │
│                                                 │
│ ElastiCache Redis (session state)               │
│ S3 Bucket (file storage)                        │
│ CloudWatch Logs                                 │
└─────────────────────────────────────────────────┘
```

**Benefits:**
- Serverless container management
- Auto-scaling
- No EC2 management
- Pay per use

### Option B: Lambda + API Gateway
**Not recommended** for this service because:
- 6 MB payload limit (too small for file uploads)
- 15-minute timeout (problematic for large files)
- Complex chunked upload state management

### Option C: EC2 with Auto Scaling
Traditional but requires more management.

---

## 3. S3 Integration Required

The current implementation stores files **locally** which won't work in AWS (containers are ephemeral).

### Changes Needed:

1. **Install AWS SDK:**
```bash
npm install @aws-sdk/client-s3 @aws-sdk/s3-request-presigner multer-s3
```

2. **Create S3 storage adapter** (see `src/storage/s3Storage.js` - to be created)

3. **Update upload-service.js** to use S3 instead of local filesystem

4. **Add endpoint to list files** from S3

5. **Add endpoint to generate presigned URLs** for secure file access

---

## 4. Required IAM Permissions

Create an IAM role/user with these permissions:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": [
        "s3:PutObject",
        "s3:GetObject",
        "s3:DeleteObject",
        "s3:ListBucket"
      ],
      "Resource": [
        "arn:aws:s3:::your-upload-bucket-name/*",
        "arn:aws:s3:::your-upload-bucket-name"
      ]
    }
  ]
}
```

---

## 5. S3 Bucket Configuration

### Bucket Policy (for presigned URLs):
```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "AllowPresignedURLs",
      "Effect": "Allow",
      "Principal": "*",
      "Action": "s3:GetObject",
      "Resource": "arn:aws:s3:::your-upload-bucket-name/*",
      "Condition": {
        "StringEquals": {
          "s3:ExistingObjectTag/public": "true"
        }
      }
    }
  ]
}
```

### CORS Configuration:
```json
[
  {
    "AllowedHeaders": ["*"],
    "AllowedMethods": ["GET", "PUT", "POST", "DELETE"],
    "AllowedOrigins": ["https://app.yourdomain.com"],
    "ExposeHeaders": ["ETag"],
    "MaxAgeSeconds": 3000
  }
]
```

### Lifecycle Policy (optional - auto-delete temp files):
```json
{
  "Rules": [
    {
      "Id": "DeleteTempFilesAfter24Hours",
      "Status": "Enabled",
      "Prefix": "temp/",
      "Expiration": {
        "Days": 1
      }
    }
  ]
}
```

---

## 6. Docker Deployment

### Build and push to ECR:
```bash
# Authenticate to ECR
aws ecr get-login-password --region us-east-1 | docker login --username AWS --password-stdin <account-id>.dkr.ecr.us-east-1.amazonaws.com

# Build
docker build -t upload-service:latest .

# Tag
docker tag upload-service:latest <account-id>.dkr.ecr.us-east-1.amazonaws.com/upload-service:latest

# Push
docker push <account-id>.dkr.ecr.us-east-1.amazonaws.com/upload-service:latest
```

---

## 7. ECS Task Definition Example

```json
{
  "family": "upload-service",
  "networkMode": "awsvpc",
  "requiresCompatibilities": ["FARGATE"],
  "cpu": "512",
  "memory": "1024",
  "containerDefinitions": [
    {
      "name": "upload-service",
      "image": "<account-id>.dkr.ecr.us-east-1.amazonaws.com/upload-service:latest",
      "portMappings": [
        {
          "containerPort": 3000,
          "protocol": "tcp"
        }
      ],
      "environment": [
        { "name": "NODE_ENV", "value": "production" },
        { "name": "PORT", "value": "3000" },
        { "name": "USE_S3_STORAGE", "value": "true" },
        { "name": "AWS_REGION", "value": "us-east-1" }
      ],
      "secrets": [
        {
          "name": "API_KEYS",
          "valueFrom": "arn:aws:secretsmanager:us-east-1:123456789:secret:upload-api-keys"
        },
        {
          "name": "REDIS_URL",
          "valueFrom": "arn:aws:secretsmanager:us-east-1:123456789:secret:redis-url"
        }
      ],
      "logConfiguration": {
        "logDriver": "awslogs",
        "options": {
          "awslogs-group": "/ecs/upload-service",
          "awslogs-region": "us-east-1",
          "awslogs-stream-prefix": "ecs"
        }
      }
    }
  ]
}
```

---

## 8. Monitoring & Alerts

### CloudWatch Metrics to Monitor:
- ECS CPU/Memory utilization
- ALB target response time
- ALB 4xx/5xx error rates
- S3 request count
- Redis connection count

### Recommended Alarms:
- CPU > 80% for 5 minutes
- Memory > 90% for 5 minutes
- 5xx errors > 10 in 5 minutes
- Redis connection failures

---

## 9. Cost Estimation (Monthly)

**Small deployment (100 GB uploads/month):**
- ECS Fargate (2 tasks, 0.5 vCPU, 1 GB): ~$30
- ALB: ~$20
- ElastiCache (cache.t3.micro): ~$12
- S3 storage (100 GB): ~$2.30
- S3 requests (10k PUT, 100k GET): ~$0.10
- Data transfer: ~$9 (100 GB out)
- **Total: ~$73/month**

**Medium deployment (1 TB uploads/month):**
- ECS Fargate (4 tasks, 1 vCPU, 2 GB): ~$120
- ALB: ~$20
- ElastiCache (cache.t3.small): ~$24
- S3 storage (1 TB): ~$23
- S3 requests (100k PUT, 1M GET): ~$1
- Data transfer: ~$90 (1 TB out)
- **Total: ~$278/month**

---

## 10. Security Checklist

- [ ] API keys stored in AWS Secrets Manager
- [ ] S3 bucket is private (no public access)
- [ ] Use presigned URLs for file access (expire in 1 hour)
- [ ] Enable S3 bucket versioning
- [ ] Enable S3 server-side encryption (SSE-S3 or SSE-KMS)
- [ ] Enable CloudTrail for S3 audit logs
- [ ] Use VPC endpoints for S3 (avoid internet gateway)
- [ ] Enable WAF on ALB (rate limiting, SQL injection protection)
- [ ] Use HTTPS only (enforce in ALB)
- [ ] Enable ClamAV virus scanning
- [ ] Set up CloudWatch log retention (30-90 days)
- [ ] Enable ECS task role (don't use access keys in container)

---

## 11. Deployment Steps

1. **Create S3 bucket** with proper CORS and lifecycle policies
2. **Create ElastiCache Redis cluster** (t3.micro for dev, t3.small+ for prod)
3. **Store secrets** in AWS Secrets Manager (API keys, Redis URL)
4. **Create ECR repository** and push Docker image
5. **Create ECS cluster** (Fargate)
6. **Create task definition** with environment variables and secrets
7. **Create ALB** with target group pointing to ECS service
8. **Create ECS service** with 2+ tasks, auto-scaling enabled
9. **Configure Route53** DNS to point to ALB
10. **Set up CloudWatch alarms** and dashboards
11. **Test uploads** using demo.html with production API URL

---

## 12. Testing Production Deployment

```bash
# Test health endpoint
curl https://api.yourdomain.com/api/health

# Test single upload (replace with your API key)
curl -X POST https://api.yourdomain.com/api/upload/single \
  -H "Authorization: Bearer your-api-key" \
  -F "file=@test.jpg"

# Test file listing
curl https://api.yourdomain.com/api/files \
  -H "Authorization: Bearer your-api-key"
```

---

## Next Steps

1. Implement S3 storage adapter (see CODE_REVIEW.md for details)
2. Add `/api/files` endpoint to list uploaded files
3. Add `/api/files/:fileId/url` endpoint for presigned URLs
4. Update demo.html to work with production URLs
5. Set up CI/CD pipeline (GitHub Actions → ECR → ECS)
