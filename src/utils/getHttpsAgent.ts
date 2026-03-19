import https from 'https';
import { readFileSync, existsSync } from 'fs';

let cachedHttpsAgent: https.Agent | undefined;

function normalizeCertificateContent(content: string): string {
  // Secrets managers and .env files often preserve escaped newlines ("\n").
  return content.replace(/\\n/g, '\n');
}

/**
 * Gets or creates an HTTPS agent configured with the CA certificate
 * from NODE_EXTRA_CA_CERTS_CONTENT or NODE_EXTRA_CA_CERTS environment variable.
 *
 * Priority order:
 * 1. NODE_EXTRA_CA_CERTS_CONTENT - certificate content as string (for containerized deployments)
 * 2. NODE_EXTRA_CA_CERTS - file path to certificate (for local development)
 * 3. undefined - if neither is configured
 *
 * @returns HTTPS agent with CA certificate, or undefined if not configured
 */
export function getHttpsAgent(): https.Agent | undefined {
  if (cachedHttpsAgent) {
    return cachedHttpsAgent;
  }

  // Priority 1: Check for certificate content directly from environment variable
  // This is useful for containerized deployments (e.g., AWS App Runner) where
  // certificates can be stored in Secrets Manager and injected as environment variables
  const caCertContent = process.env.NODE_EXTRA_CA_CERTS_CONTENT;
  if (caCertContent) {
    try {
      cachedHttpsAgent = new https.Agent({
        ca: normalizeCertificateContent(caCertContent),
        rejectUnauthorized: true,
      });
      return cachedHttpsAgent;
    } catch (error) {
      console.warn('Failed to load CA certificate from NODE_EXTRA_CA_CERTS_CONTENT:', error);
      return undefined;
    }
  }

  // Priority 2: Check for file path (backward compatibility for local development)
  const caCertPath = process.env.NODE_EXTRA_CA_CERTS;
  if (!caCertPath || !existsSync(caCertPath)) {
    return undefined;
  }

  try {
    const caCert = readFileSync(caCertPath, 'utf8');
    cachedHttpsAgent = new https.Agent({
      ca: caCert,
      rejectUnauthorized: true,
    });
    return cachedHttpsAgent;
  } catch (error) {
    console.warn('Failed to load CA certificate from NODE_EXTRA_CA_CERTS:', error);
    return undefined;
  }
}
