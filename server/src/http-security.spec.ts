import {
  allowedFrontendOrigin,
  configureHttpSecurity,
  DEFAULT_FRONTEND_ORIGIN,
} from './http-security';
import { Body, Controller, type INestApplication, Post } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import express, { type Request } from 'express';
import { request, type Server } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { deflateSync, gzipSync } from 'node:zlib';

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
    ['::ffff:10.0.0.0/8', '203.0.113.20', '198.51.100.10', '203.0.113.20'],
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

describe('Nest HTTP body parsing', () => {
  let app: INestApplication<Server>;
  let finishRequest: (() => void) | undefined;

  @Controller('body')
  class BodyController {
    @Post()
    echo(@Body() body: unknown) {
      finishRequest?.();
      return body;
    }
  }

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [BodyController],
    }).compile();
    app = module.createNestApplication<INestApplication<Server>>({
      logger: false,
    });
    await app.listen(0, '127.0.0.1');
  });

  afterEach(() => {
    finishRequest = undefined;
  });

  afterAll(async () => {
    await app?.close();
  });

  function post(
    body: Buffer,
    contentType = 'application/json',
    encoding = 'gzip',
    trailer?: Buffer,
  ): Promise<{ status: number | undefined; body: unknown }> {
    const { port } = app.getHttpServer().address() as AddressInfo;
    return new Promise((resolve, reject) => {
      const client = request(
        {
          hostname: '127.0.0.1',
          port,
          path: '/body',
          method: 'POST',
          agent: false,
          headers: {
            'Content-Type': contentType,
            'Content-Encoding': encoding,
            'Content-Length': body.length + (trailer?.length ?? 0),
          },
        },
        (response) => {
          let received = '';
          response.setEncoding('utf8');
          response.on('data', (chunk: string) => {
            received += chunk;
          });
          response.once('error', reject);
          response.once('end', () => {
            try {
              resolve({
                status: response.statusCode,
                body: JSON.parse(received) as unknown,
              });
            } catch (error) {
              reject(error instanceof Error ? error : new Error(String(error)));
            }
          });
        },
      );
      client.once('error', reject);
      client.setTimeout(3000, () => {
        client.destroy(new Error('Body parser test request timed out'));
      });
      if (trailer) {
        finishRequest = () => {
          finishRequest = undefined;
          client.end(trailer);
        };
        client.write(body);
      } else {
        client.end(body);
      }
    });
  }

  test('parses compressed JSON and extended URL-encoded forms', async () => {
    await expect(post(gzipSync('{"value":"json"}'))).resolves.toEqual({
      status: 201,
      body: { value: 'json' },
    });
    await expect(
      post(gzipSync('value[one]=form'), 'application/x-www-form-urlencoded'),
    ).resolves.toEqual({ status: 201, body: { value: { one: 'form' } } });
  });

  test.each([
    ['invalid gzip', Buffer.from('invalid gzip'), 400],
    ['malformed JSON', gzipSync('{"value":'), 400],
    [
      'oversized decompressed body',
      gzipSync(JSON.stringify({ value: 'x'.repeat(110_000) })),
      413,
    ],
  ])('rejects %s', async (_description, payload, status) => {
    await expect(post(payload)).resolves.toMatchObject({ status });
  });

  test('keeps serving after trailing bytes arrive after a deflate frame', async () => {
    const frame = Buffer.concat([
      deflateSync('{"value":"deflate"}'),
      Buffer.alloc(1),
    ]);
    // Wait for Nest to reach the handler before sending the trailer.
    await expect(
      post(frame, 'application/json', 'deflate', Buffer.alloc(64, 1)),
    ).resolves.toEqual({ status: 201, body: { value: 'deflate' } });
    await expect(post(gzipSync('{"value":"next"}'))).resolves.toEqual({
      status: 201,
      body: { value: 'next' },
    });
  });
});
