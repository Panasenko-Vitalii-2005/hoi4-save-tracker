import {
  allowedFrontendOrigin,
  configureHttpSecurity,
  DEFAULT_FRONTEND_ORIGIN,
} from './http-security';
import type { INestApplication } from '@nestjs/common';
import express, { type Request } from 'express';
import type { Socket } from 'node:net';

describe('HTTP security configuration', () => {
  test.each([
    ['', '10.253.247.2', '198.51.100.10', '10.253.247.2'],
    [
      '10.253.247.2/32',
      '10.253.247.2',
      '203.0.113.1, 198.51.100.10',
      '198.51.100.10',
    ],
    ['10.253.247.2/32', '10.253.247.3', '198.51.100.10', '10.253.247.3'],
    ['10.253.247.2/32', '::ffff:10.253.247.2', '2001:db8::10', '2001:db8::10'],
    ['2001:db8::2/128', '2001:db8::2', '2001:db8::10', '2001:db8::10'],
    ['2001:db8::2/128', '2001:db8::3', '2001:db8::10', '2001:db8::3'],
  ])(
    'resolves actual Express identity with trust=%s peer=%s',
    (trust, peer, forwarded, expected) => {
      const previous = process.env.HOI4_TRUSTED_PROXY_CIDRS;
      try {
        process.env.HOI4_TRUSTED_PROXY_CIDRS = trust;
        const instance = express();
        configureHttpSecurity({
          enableCors: jest.fn(),
          use: jest.fn(),
          getHttpAdapter: () => ({ getInstance: () => instance }),
          get: () => ({ middleware: jest.fn() }),
        } as unknown as INestApplication);
        const incoming = Object.create(express.request) as Request;
        incoming.app = instance;
        incoming.socket = { remoteAddress: peer } as Socket;
        incoming.headers = {
          'x-forwarded-for': forwarded,
          'x-real-ip': '203.0.113.99',
          forwarded: 'for=203.0.113.99',
        };
        expect(incoming.ip).toBe(expected);
      } finally {
        if (previous === undefined) delete process.env.HOI4_TRUSTED_PROXY_CIDRS;
        else process.env.HOI4_TRUSTED_PROXY_CIDRS = previous;
      }
    },
  );

  test('exposes persistence outcome and hash without weakening credentialed CORS', () => {
    const enableCors = jest.fn();
    configureHttpSecurity({
      enableCors,
      use: jest.fn(),
      getHttpAdapter: () => ({ getInstance: () => ({ set: jest.fn() }) }),
      get: () => ({ middleware: jest.fn() }),
    } as unknown as INestApplication);
    expect(enableCors).toHaveBeenCalledWith({
      origin: allowedFrontendOrigin(),
      credentials: true,
      allowedHeaders: [
        'Content-Type',
        'X-CSRF-Token',
        'X-Expected-Batch-Account',
        'X-Expected-Storage-Account',
      ],
      exposedHeaders: [
        'X-Analysis-Hash',
        'X-Analysis-Persistence',
        'Retry-After',
        'X-Storage-Account-Bound',
      ],
    });
  });
  test('uses the Vite development origin by default', () => {
    expect(allowedFrontendOrigin(undefined)).toBe(DEFAULT_FRONTEND_ORIGIN);
    expect(allowedFrontendOrigin('  ')).toBe(DEFAULT_FRONTEND_ORIGIN);
  });

  test('accepts an explicit HTTP or HTTPS origin', () => {
    expect(allowedFrontendOrigin('https://tracker.example.com')).toBe(
      'https://tracker.example.com',
    );
    expect(allowedFrontendOrigin('http://localhost:8081')).toBe(
      'http://localhost:8081',
    );
    expect(allowedFrontendOrigin('https://tracker.example.com/')).toBe(
      'https://tracker.example.com',
    );
  });

  test.each([
    'tracker.example.com',
    'file:///tmp/app',
    'https://example.com/path',
  ])('rejects non-origin value %s', (value) =>
    expect(() => allowedFrontendOrigin(value)).toThrow(),
  );
});
