---
sidebar_position: 3
---

# Deploy to AWS App Runner

This guide covers deploying the Tableau MCP server to AWS App Runner with OAuth authentication.

## Prerequisites

- AWS Account with App Runner access
- AWS CLI configured (optional, for CLI-based deployment)
- Docker image registry access (ECR, Docker Hub, or other)
- Tableau Server with OAuth configured
- SSL/TLS certificate for Tableau Server (if using custom CA)

## Overview

AWS App Runner automatically handles HTTPS termination, so your application listens on HTTP internally. App Runner acts as a reverse proxy, requiring `TRUST_PROXY_CONFIG=1` to be set.

## Step 1: Build and Push Docker Image

First, build your Docker image:

```bash
docker build -t tableau-mcp .
```

Tag and push to your container registry (AWS ECR example):

```bash
# Get AWS account ID and region
AWS_ACCOUNT_ID=$(aws sts get-caller-identity --query Account --output text)
AWS_REGION=us-east-1

# Create ECR repository (if it doesn't exist)
aws ecr create-repository --repository-name tableau-mcp --region $AWS_REGION

# Login to ECR
aws ecr get-login-password --region $AWS_REGION | docker login --username AWS --password-stdin $AWS_ACCOUNT_ID.dkr.ecr.$AWS_REGION.amazonaws.com

# Tag and push
docker tag tableau-mcp:latest $AWS_ACCOUNT_ID.dkr.ecr.$AWS_REGION.amazonaws.com/tableau-mcp:latest
docker push $AWS_ACCOUNT_ID.dkr.ecr.$AWS_REGION.amazonaws.com/tableau-mcp:latest
```

## Step 2: Create App Runner Service

### Option A: Using AWS Console

1. Navigate to AWS App Runner in the AWS Console
2. Click "Create service"
3. Choose "Container registry" → "Amazon ECR" (or your registry)
4. Select your image repository and tag
5. Configure service settings:
   - **Service name**: `tableau-mcp` (or your preferred name)
   - **Virtual CPU**: 1 vCPU (minimum recommended)
   - **Memory**: 2 GB (minimum recommended)
   - **Port**: `8080` (matches `apprunner.yaml` configuration)
6. Configure environment variables (see Step 3)
7. Review and create the service

### Option B: Using AWS CLI

```bash
aws apprunner create-service \
  --service-name tableau-mcp \
  --source-configuration '{
    "ImageRepository": {
      "ImageIdentifier": "'$AWS_ACCOUNT_ID'.dkr.ecr.'$AWS_REGION'.amazonaws.com/tableau-mcp:latest",
      "ImageConfiguration": {
        "Port": "8080",
        "RuntimeEnvironmentVariables": {
          "TRANSPORT": "http",
          "AUTH": "oauth",
          "TRUST_PROXY_CONFIG": "1"
        }
      },
      "ImageRepositoryType": "ECR"
    }
  }' \
  --instance-configuration '{
    "Cpu": "1 vCPU",
    "Memory": "2 GB"
  }'
```

## Step 3: Configure Environment Variables

### Required Environment Variables

Set these environment variables in App Runner (via Console or CLI):

| Variable | Description | Example |
|----------|-------------|---------|
| `TRANSPORT` | MCP transport type | `http` |
| `AUTH` | Authentication method | `oauth` |
| `OAUTH_ISSUER` | Your App Runner service URL | `https://your-service-name.region.awsapprunner.com` |
| `OAUTH_JWE_PRIVATE_KEY` | Private key for JWE encryption | (see below) |
| `SERVER` | Tableau Server URL | `https://your-tableau-server.com` |
| `TRUST_PROXY_CONFIG` | Enable proxy trust | `1` |
| `NODE_EXTRA_CA_CERTS_CONTENT` | CA certificate content (if needed) | (see below) |

### Using AWS Secrets Manager (Recommended)

For sensitive values like `OAUTH_JWE_PRIVATE_KEY` and `NODE_EXTRA_CA_CERTS_CONTENT`, use AWS Secrets Manager:

1. **Create secrets in Secrets Manager:**

```bash
# Store OAuth private key
aws secretsmanager create-secret \
  --name tableau-mcp/oauth-jwe-private-key \
  --secret-string "-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----"

# Store CA certificate (if needed)
aws secretsmanager create-secret \
  --name tableau-mcp/ca-certificate \
  --secret-string "-----BEGIN CERTIFICATE-----\n...\n-----END CERTIFICATE-----"
```

2. **Reference secrets in App Runner:**

In the AWS Console, when configuring environment variables, select "Reference secrets" and choose your secrets.

Or via CLI, update your service configuration to reference secrets:

```json
{
  "RuntimeEnvironmentSecrets": {
    "OAUTH_JWE_PRIVATE_KEY": "arn:aws:secretsmanager:region:account:secret:tableau-mcp/oauth-jwe-private-key",
    "NODE_EXTRA_CA_CERTS_CONTENT": "arn:aws:secretsmanager:region:account:secret:tableau-mcp/ca-certificate"
  }
}
```

### Optional Environment Variables

| Variable | Description | Default |
|----------|-------------|---------|
| `SITE_NAME` | Tableau site name | (empty) |
| `OAUTH_LOCK_SITE` | Require specific site login | `true` |
| `OAUTH_REDIRECT_URI` | OAuth redirect URI | `${OAUTH_ISSUER}/Callback` |
| `CORS_ORIGIN_CONFIG` | Allowed CORS origins | `*` |
| `DEFAULT_LOG_LEVEL` | Logging level | `debug` |

## Step 4: Configure Tableau Server

**Required**: Update Tableau Server to allow OAuth redirect URIs for your App Runner service:

```bash
# Get your App Runner service URL (format: https://service-name.region.awsapprunner.com)
APP_RUNNER_HOST=your-service-name.region.awsapprunner.com

# Configure Tableau Server
tsm configuration set -k oauth.allowed_redirect_uri_hosts -v $APP_RUNNER_HOST
tsm pending-changes apply
```

:::info

If you have multiple hosts, separate them with commas:
```bash
tsm configuration set -k oauth.allowed_redirect_uri_hosts -v "host1.com,host2.com"
```

:::

## Step 5: Update OAUTH_ISSUER After Deployment

After your App Runner service is created, you'll receive a service URL. Update the `OAUTH_ISSUER` environment variable:

1. Go to your App Runner service in the AWS Console
2. Click "Configuration" → "Environment variables"
3. Update `OAUTH_ISSUER` to your service URL: `https://your-service-name.region.awsapprunner.com`
4. Save and deploy

## Step 6: Configure MCP Clients

Once deployed, configure your MCP clients to connect to the App Runner service:

```json
{
  "mcpServers": {
    "tableau": {
      "type": "streamable-http",
      "url": "https://your-service-name.region.awsapprunner.com/tableau-mcp"
    }
  }
}
```

The project includes a template file `config.http.json` which you can use as an example.

## Certificate Handling

The MCP server supports two methods for providing CA certificates:

### Option 1: Environment Variable Content (Recommended)

Set `NODE_EXTRA_CA_CERTS_CONTENT` with the certificate content as a string. This works well with AWS Secrets Manager:

```bash
# Store certificate in Secrets Manager
aws secretsmanager create-secret \
  --name tableau-mcp/ca-certificate \
  --secret-string "$(cat sectigo-intermediate.pem)"
```

Then reference it in App Runner environment variables.

### Option 2: File Path

Copy the certificate into your Docker image and set `NODE_EXTRA_CA_CERTS` to the file path. Update your `Dockerfile`:

```dockerfile
COPY sectigo-intermediate.pem /app/certs/sectigo-intermediate.pem
ENV NODE_EXTRA_CA_CERTS=/app/certs/sectigo-intermediate.pem
```

:::info

For local development, continue using `NODE_EXTRA_CA_CERTS` with a file path in your `.env` file. The changes are backward compatible.

:::

## Troubleshooting

### OAuth Redirect Errors

If you see redirect URI errors:

1. Verify `OAUTH_ISSUER` matches your App Runner service URL exactly
2. Check Tableau Server configuration: `tsm configuration get -k oauth.allowed_redirect_uri_hosts`
3. Ensure the hostname (without protocol) is added to Tableau Server's allowed hosts

### Certificate Errors

If you see SSL certificate errors:

1. Verify `NODE_EXTRA_CA_CERTS_CONTENT` contains the full certificate chain
2. Check that the certificate content includes intermediate and root certificates
3. Review App Runner logs for certificate loading warnings

### Port Configuration

App Runner automatically sets the `PORT` environment variable. Ensure your `apprunner.yaml` matches:

```yaml
network:
  port: 8080
  env: PORT
```

### Proxy Trust Issues

If requests fail with proxy-related errors:

1. Verify `TRUST_PROXY_CONFIG=1` is set
2. Check App Runner service logs for proxy header issues

## Monitoring and Logs

- **App Runner Logs**: View in CloudWatch Logs under `/aws/apprunner/service-name/service-id`
- **Application Logs**: Check `DEFAULT_LOG_LEVEL` environment variable (set to `debug` for verbose logging)

## Cost Considerations

App Runner pricing is based on:
- **Compute**: vCPU and memory allocation
- **Requests**: Number of requests processed
- **Data transfer**: Outbound data transfer

For development/testing, use minimal instance sizes (1 vCPU, 2 GB memory). Scale up for production workloads.

## Security Best Practices

1. **Use Secrets Manager** for sensitive values (`OAUTH_JWE_PRIVATE_KEY`, certificates)
2. **Restrict CORS** origins in production (`CORS_ORIGIN_CONFIG`)
3. **Enable site locking** (`OAUTH_LOCK_SITE=true`) to restrict Tableau site access
4. **Monitor logs** for unauthorized access attempts
5. **Rotate secrets** regularly in Secrets Manager
6. **Use VPC** configuration if your Tableau Server is in a private network

## Next Steps

- Review [OAuth Configuration](../configuration/mcp-config/oauth.md) for detailed OAuth settings
- See [HTTP Server Configuration](../configuration/mcp-config/http-server.md) for additional HTTP server options
- Check [Environment Variables](../configuration/mcp-config/env-vars.md) for all available configuration options
