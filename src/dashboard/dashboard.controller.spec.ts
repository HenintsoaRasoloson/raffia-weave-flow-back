import { GUARDS_METADATA } from '@nestjs/common/constants';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { DashboardController } from './dashboard.controller';

jest.mock('../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

describe('DashboardController', () => {
  it('requires an authenticated user on every route', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, DashboardController)).toContain(
      JwtAuthGuard,
    );
  });
});
