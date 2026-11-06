import {
  ForbiddenException,
  Injectable,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Response } from 'express';
import { requireLocalSavesEnabled } from '../saves/local-saves-access';
import { readSessionCookie } from './auth.cookie';
import { authHttpError } from './auth.http-error';
import { AuthService } from './auth.service';
import type { AuthenticatedRequest } from './current-user.decorator';
import { CsrfService } from './csrf.service';
import {
  BATCH_ACCOUNT_BINDING,
  EXPECTED_BATCH_ACCOUNT_HEADER,
  EXPECTED_STORAGE_ACCOUNT_HEADER,
  IS_PUBLIC_ROUTE,
  LOCAL_SAVE_ACCESS,
  STORAGE_ACCOUNT_BINDING,
  STORAGE_ACCOUNT_BOUND_HEADER,
} from './route-access.decorator';

@Injectable()
export class SessionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly auth: AuthService,
    private readonly csrf: CsrfService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const targets = [context.getHandler(), context.getClass()];
    const localAccess = this.reflector.getAllAndOverride<'route' | 'input'>(
      LOCAL_SAVE_ACCESS,
      targets,
    );
    const body: unknown = request.body;
    if (
      localAccess === 'route' ||
      (localAccess === 'input' &&
        !request.is('multipart/form-data') &&
        body !== null &&
        typeof body === 'object' &&
        'path' in body)
    ) {
      requireLocalSavesEnabled();
    }

    // CORS preflight is handled before Nest; do not authenticate explicit OPTIONS.
    if (request.method === 'OPTIONS') return true;

    if (!this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_ROUTE, targets)) {
      const token = readSessionCookie(request.headers.cookie);
      if (!token) throw new UnauthorizedException('Invalid authentication');
      try {
        request.user = await this.auth.authenticateSession(token);
      } catch (error) {
        authHttpError(error);
      }
    }

    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
      this.csrf.validate(request);
    }
    const binding = this.reflector.getAllAndOverride<
      'always' | 'batch-response'
    >(BATCH_ACCOUNT_BINDING, targets);
    if (
      binding === 'always' ||
      (binding === 'batch-response' && request.query?.response === 'batch')
    ) {
      if (
        !request.user ||
        request.get(EXPECTED_BATCH_ACCOUNT_HEADER) !== request.user.id
      ) {
        throw new ForbiddenException({
          code: 'BATCH_ACCOUNT_MISMATCH',
          message: 'The batch request does not match the signed-in account.',
        });
      }
    }
    const storageBinding = this.reflector.getAllAndOverride<
      'required' | 'optional'
    >(STORAGE_ACCOUNT_BINDING, targets);
    const storageAccount = request.get(EXPECTED_STORAGE_ACCOUNT_HEADER);
    if (
      storageBinding &&
      (storageBinding === 'required' || storageAccount !== undefined)
    ) {
      if (!request.user || storageAccount !== request.user.id) {
        throw new ForbiddenException({
          code: 'STORAGE_ACCOUNT_MISMATCH',
          message: 'The storage request does not match the signed-in account.',
        });
      }
      context
        .switchToHttp()
        .getResponse<Response>()
        .setHeader(STORAGE_ACCOUNT_BOUND_HEADER, '1');
    }
    return true;
  }
}
