# AWS S3 Storage Setup Guide

## Overview

By default, files are stored on local disk (`./uploads/`). For production, you should use AWS S3 for:
- **Scalability**: No disk space limits
- **Durability**: 99.999999999% durability
- **Multi-instance**: Multiple servers can share the same storage
- **CDN Integration**: Easy CloudFront integration

## Quick Setup

### 1. Create S3 Bucket

```bash
# Using AWS CLI
aws s3 mb s3://your-upload-bucket --region us-east-1

# Set bucket policy (private by default)
aws s3api put-public-access-block \
  --bucket your-upload-bucket \
  --public-access-block-configuration \
  "BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true"
```

Or via AWS Console:
1. Go to S3 → Create bucket
2. Name: `your-upload-bucket`
3. Region: `us-east-1` (or your preferred region)
4. Block all public access: ✅ Enabled
5. Versioning: Optional (recommended for production)
6. Encryption: Enable (SSE-S3 or SSE-KMS)

### 2. Configure IAM Permissions

**Option A: IAM Role (Recommended for EC2/ECS/Lambda)**

Create IAM role with this policy:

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
        "arn:aws:s3:::your-upload-bucket",
        "arn:aws:s3:::your-upload-bucket/*"
      ]
    }
  ]
}
```

Attach this role to your EC2 instance or ECS task.

**Option B: IAM User (For local testing or non-AWS environments)**

1. Create IAM user: `upload-service-user`
2. Attach the policy above
3. Create access keys
4. Set environment variables:
   ```bash
   AWS_ACCESS_KEY_ID=AKIA...
   AWS_SECRET_ACCESS_KEY=...
   ```

### 3. Enable S3 in Your Application

Update `.env`:

```bash
USE_S3_STORAGE=true
AWS_S3_BUCKET=your-upload-bucket
AWS_REGION=us-east-1

# If using IAM user (not needed for IAM role):
# AWS_ACCESS_KEY_ID=AKIA...
# AWS_SECRET_ACCESS_KEY=...
```

### 4. Restart and Test

```bash
npm start

# Test upload
curl -X POST http://localhost:3000/api/upload/single \
  -H "Authorization: Bearer your-api-key" \
  -F "file=@test.txt"

# Response will show S3 path:
# "finalPath": "s3://your-upload-bucket/text/1234567890-abc123-test.txt"
```

### 5. Verify in S3

```bash
# List files in bucket
aws s3 ls s3://your-upload-bucket/ --recursive

# Or check in AWS Console
# S3 → your-upload-bucket → Browse
```

## File Organization in S3

Files are organized by category:

```
your-upload-bucket/
├── image/
│   ├── 1234567890-abc123-photo.jpg
│   └── 1234567891-def456-avatar.png
├── video/
│   └── 1234567892-ghi789-movie.mp4
├── document/
│   └── 1234567893-jkl012-report.pdf
└── text/
    └── 1234567894-mno345-notes.txt
```

## Lifecycle Policies (Optional)

Automatically delete old files or move to cheaper storage:

```json
{
  "Rules": [
    {
      "Id": "DeleteOldUploads",
      "Status": "Enabled",
      "Prefix": "",
      "Expiration": {
        "Days": 90
      }
    },
    {
      "Id": "MoveToGlacier",
      "Status": "Enabled",
      "Prefix": "",
      "Transitions": [
        {
          "Days": 30,
          "StorageClass": "GLACIER"
        }
      ]
    }
  ]
}
```

Apply via CLI:
```bash
aws s3api put-bucket-lifecycle-configuration \
  --bucket your-upload-bucket \
  --lifecycle-configuration file://lifecycle.json
```

## CORS Configuration (If serving files directly)

If you need to serve files directly from S3 to browsers:

```json
[
  {
    "AllowedHeaders": ["*"],
    "AllowedMethods": ["GET", "HEAD"],
    "AllowedOrigins": ["https://your-frontend-domain.com"],
    "ExposeHeaders": ["ETag"],
    "MaxAgeSeconds": 3000
  }
]
```

Apply via CLI:
```bash
aws s3api put-bucket-cors \
  --bucket your-upload-bucket \
  --cors-configuration file://cors.json
```

## CloudFront CDN (Optional)

For faster file delivery worldwide:

1. Create CloudFront distribution
2. Origin: Your S3 bucket
3. Origin Access Identity: Create new
4. Update S3 bucket policy to allow CloudFront
5. Use CloudFront URL for file downloads

## Presigned URLs

The service includes presigned URL generation for secure file downloads:

```bash
# Get presigned URL (valid for 1 hour)
curl http://localhost:3000/api/files/text/1234567890-abc123-test.txt/url \
  -H "Authorization: Bearer your-api-key"

# Response:
{
  "success": true,
  "data": {
    "url": "https://your-bucket.s3.amazonaws.com/text/...?X-Amz-Algorithm=...",
    "expiresIn": 3600,
    "expiresAt": "2026-03-01T17:00:00.000Z"
  }
}
```

## Cost Estimation

**S3 Standard Pricing (us-east-1)**:
- Storage: $0.023 per GB/month
- PUT requests: $0.005 per 1,000 requests
- GET requests: $0.0004 per 1,000 requests
- Data transfer out: $0.09 per GB (first 10 TB)

**Example**: 10,000 uploads/month, 100 MB average, 50,000 downloads:
- Storage: 1 TB × $0.023 = $23/month
- PUT: 10,000 × $0.005/1000 = $0.05/month
- GET: 50,000 × $0.0004/1000 = $0.02/month
- Transfer: 5 TB × $0.09 = $450/month
- **Total**: ~$473/month

Use CloudFront to reduce transfer costs significantly.

## Monitoring

Set up CloudWatch alarms for:
- Bucket size (approaching limits)
- Request errors (4xx, 5xx)
- High request rates (potential abuse)

```bash
# Get bucket metrics
aws cloudwatch get-metric-statistics \
  --namespace AWS/S3 \
  --metric-name BucketSizeBytes \
  --dimensions Name=BucketName,Value=your-upload-bucket \
  --start-time 2026-03-01T00:00:00Z \
  --end-time 2026-03-02T00:00:00Z \
  --period 86400 \
  --statistics Average
```

## Troubleshooting

### "Access Denied" errors
- Check IAM permissions
- Verify bucket name is correct
- Ensure bucket is in the correct region
- Check if using IAM role, it's attached to EC2/ECS

### Files not appearing in S3
- Check application logs for upload errors
- Verify `USE_S3_STORAGE=true` in .env
- Test AWS credentials: `aws s3 ls s3://your-upload-bucket`

### Slow uploads
- Check network latency to S3 region
- Consider using S3 Transfer Acceleration
- Use multipart upload for large files (already implemented)

## Security Best Practices

✅ **DO**:
- Use IAM roles instead of access keys when possible
- Enable bucket encryption (SSE-S3 or SSE-KMS)
- Block all public access
- Use presigned URLs for downloads
- Enable versioning for important data
- Set up CloudTrail logging
- Use VPC endpoints for private access

❌ **DON'T**:
- Make bucket public
- Commit AWS credentials to git
- Use root account credentials
- Allow anonymous uploads
- Disable encryption

## Migration from Local to S3

If you have existing files on local disk:

```bash
# Sync local uploads to S3
aws s3 sync ./uploads/ s3://your-upload-bucket/ \
  --exclude "temp/*"

# Verify
aws s3 ls s3://your-upload-bucket/ --recursive --summarize

# After verification, enable S3 in .env
USE_S3_STORAGE=true
```

## Switching Back to Local Storage

If you need to disable S3:

```bash
# In .env
USE_S3_STORAGE=false

# Restart service
npm restart
```

Files will be stored locally again. Existing S3 files remain accessible via the `/files` API endpoints.
