import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { getAuthConfig } from '../auth/auth.config';
import { NotificationsGateway } from './notifications.gateway';
import { NotificationsService } from './notifications.service';

@Module({
  imports: [
    JwtModule.registerAsync({
      useFactory: () => ({
        secret: getAuthConfig().accessTokenSecret,
      }),
    }),
  ],
  providers: [NotificationsService, NotificationsGateway],
  exports: [NotificationsService],
})
export class NotificationsModule {}
