import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { UserRole } from '../../generated/prisma/client';
import type { AuthenticatedRequest } from '../auth.types';

@Injectable()
export class AdminGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const user = request.user;

    if (!user?.sub) {
      throw new ForbiddenException('Droits administrateur requis (gérant).');
    }

    if (user.isAdmin || user.role === UserRole.GERANT) {
      return true;
    }

    throw new ForbiddenException('Droits administrateur requis (gérant).');
  }
}
