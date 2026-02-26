# AWS SDK Dependencies Installation

## Required for S3 Integration

Add these dependencies to your `package.json`:

```bash
npm install @aws-sdk/client-s3 @aws-sdk/s3-request-presigner @aws-sdk/node-http-handler
```

## Updated package.json dependencies section:

```json
{
  "dependencies": {
    "@aws-sdk/client-s3": "^3.515.0",
    "@aws-sdk/s3-request-presigner": "^3.515.0", 
    "@aws-sdk/node-http-handler": "^3.374.0",
    "compression": "^1.7.4",
    "cors": "^2.8.5",
    "dotenv": "^16.4.5",
    "express": "^4.18.2",
    "express-rate-limit": "^7.2.0",
    "helmet": "^7.1.0",
    "multer": "^1.4.5-lts.1",
    "pino": "^9.0.0",
    "pino-pretty": "^11.0.0",
    "socket.io": "^4.6.1"
  }
}
```

## Optional: For DynamoDB metadata storage

If you want to store file metadata in DynamoDB:

```bash
npm install @aws-sdk/client-dynamodb @aws-sdk/lib-dynamodb
```

## Optional: For input validation

```bash
npm install zod
# or
npm install joi
```

## Optional: For content-type detection

```bash
npm install file-type
```

## Optional: For SVG sanitization

```bash
npm install isomorphic-dompurify
```

## Quick Install Command

Copy and paste this to install all required dependencies:

```bash
npm install @aws-sdk/client-s3 @aws-sdk/s3-request-presigner @aws-sdk/node-http-handler
```

## Verify Installation

After installing, verify the packages are in your `node_modules`:

```bash
ls node_modules/@aws-sdk/
```

You should see:
- client-s3
- s3-request-presigner
- node-http-handler

## AWS Credentials Configuration

The AWS SDK will automatically look for credentials in this order:

1. **Environment variables:**
   ```bash
   AWS_ACCESS_KEY_ID=your-key
   AWS_SECRET_ACCESS_KEY=your-secret
   AWS_REGION=us-east-1
   ```

2. **IAM role** (recommended for ECS/EC2):
   - Attach IAM role to ECS task or EC2 instance
   - No need to set access keys in environment

3. **AWS credentials file** (`~/.aws/credentials`):
   ```ini
   [default]
   aws_access_key_id = your-key
   aws_secret_access_key = your-secret
   ```

## Testing Locally with LocalStack

If you want to test S3 integration locally without AWS:

```bash
# Install LocalStack
pip install localstack

# Start LocalStack with S3
localstack start

# Set endpoint in your code
const s3Client = new S3Client({
  region: 'us-east-1',
  endpoint: 'http://localhost:4566',
  forcePathStyle: true,
  credentials: {
    accessKeyId: 'test',
    secretAccessKey: 'test'
  }
});
```

## Docker Build Considerations

If using Docker, make sure your `Dockerfile` includes:

```dockerfile
# Install dependencies (including AWS SDK)
COPY package*.json ./
RUN npm ci --only=production

# AWS credentials should be passed via environment variables
# NOT baked into the image
```

## Size Impact

The AWS SDK v3 is modular, so you only install what you need:

- `@aws-sdk/client-s3`: ~5 MB
- `@aws-sdk/s3-request-presigner`: ~500 KB
- `@aws-sdk/node-http-handler`: ~200 KB

**Total added size:** ~6 MB (minimal impact)

## Troubleshooting

### Error: "Cannot find module '@aws-sdk/client-s3'"

**Solution:** Run `npm install @aws-sdk/client-s3`

### Error: "Missing credentials in config"

**Solution:** Set AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY environment variables, or attach IAM role to ECS task.

### Error: "The bucket does not exist"

**Solution:** Create the S3 bucket first:
```bash
aws s3 mb s3://your-bucket-name --region us-east-1
```

### Error: "Access Denied"

**Solution:** Check IAM permissions. The role/user needs:
- `s3:PutObject`
- `s3:GetObject`
- `s3:DeleteObject`
- `s3:ListBucket`
