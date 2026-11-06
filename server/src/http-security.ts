import type { INestApplication } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { trustedProxyCidrs } from './security/alpha-security.config';
import { AbuseProtectionService } from './security/abuse-protection.service';
import {
  EXPECTED_BATCH_ACCOUNT_HEADER,
  EXPECTED_STORAGE_ACCOUNT_HEADER,
  STORAGE_ACCOUNT_BOUND_HEADER,
} from './auth/route-access.decorator';

export const DEFAULT_FRONTEND_ORIGIN = 'http://localhost:5173';

export function allowedFrontendOrigin(
  configured = process.env.HOI4_CORS_ORIGIN,
): string {
  const value = configured?.trim();
  if (!value) return DEFAULT_FRONTEND_ORIGIN;

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('HOI4_CORS_ORIGIN must be a valid HTTP(S) origin');
  }
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username !== '' ||
    url.password !== '' ||
    url.pathname !== '/' ||
    url.search !== '' ||
    url.hash !== ''
  ) {
    throw new Error('HOI4_CORS_ORIGIN must be a valid HTTP(S) origin');
  }
  return url.origin;
}

export function configureHttpSecurity(app: INestApplication): void {
  const proxies = trustedProxyCidrs();
  // Trust only known immediate proxies; Express walks the chain right-to-left.
  const http = app.getHttpAdapter().getInstance() as {
    set: (name: string, value: string[] | boolean) => void;
  };
  http.set('trust proxy', proxies.length ? proxies : false);
  app.enableCors({
    origin: allowedFrontendOrigin(),
    credentials: true,
    allowedHeaders: [
      'Content-Type',
      'X-CSRF-Token',
      EXPECTED_BATCH_ACCOUNT_HEADER,
      EXPECTED_STORAGE_ACCOUNT_HEADER,
    ],
    exposedHeaders: [
      'X-Analysis-Hash',
      'X-Analysis-Persistence',
      'Retry-After',
      STORAGE_ACCOUNT_BOUND_HEADER,
    ],
  });
  app.use((_request: Request, response: Response, next: NextFunction) => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('X-Frame-Options', 'DENY');
    response.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });
  // Installed before Nest's body parser/guards/interceptors. Invalid requests
  // consume the IP/global budget without doing password/upload/worker work.
  app.use(app.get(AbuseProtectionService).middleware);
}
