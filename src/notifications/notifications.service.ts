import { Injectable, Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { NotificationsGateway } from './notifications.gateway';
import type { NotificationType } from './notification.types';

export type NotificationPayload = {
  type: NotificationType | string;
  title: string;
  message: string;
  data?: Record<string, unknown>;
  actionUrl?: string;
  priority?: 'low' | 'normal' | 'high';
};

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);
  private gateway: NotificationsGateway;
  private readonly connectedClients = new Map<
    string,
    { userId: string; role: string }
  >();

  constructor(private readonly jwtService: JwtService) {}

  setGateway(gateway: NotificationsGateway) {
    this.gateway = gateway;
  }

  async notifyGlobal(payload: NotificationPayload) {
    if (!this.gateway) {
      this.logger.warn('Gateway not initialized');
      return;
    }
    this.gateway.sendGlobalNotification(payload);
  }

  async notifyRole(role: string, payload: NotificationPayload) {
    if (!this.gateway) {
      this.logger.warn('Gateway not initialized');
      return;
    }
    this.gateway.sendRoleNotification(role, payload);
  }

  async notifyRoles(roles: string[], payload: NotificationPayload) {
    if (!this.gateway) {
      this.logger.warn('Gateway not initialized');
      return;
    }
    this.gateway.sendMultiRoleNotification(roles, payload);
  }

  async notifyUser(userId: string, payload: NotificationPayload) {
    if (!this.gateway) {
      this.logger.warn('Gateway not initialized');
      return;
    }
    this.gateway.sendUserNotification(userId, payload);
  }

  verifyToken(token: string) {
    if (!token || typeof token !== 'string') {
      throw new Error('Missing token');
    }

    const raw = token.startsWith('Bearer ') ? token.slice(7) : token;

    try {
      const payload = this.jwtService.verify<{
        sub: string;
        email: string;
        name: string;
        role: string;
        isAdmin?: boolean;
      }>(raw);
      return {
        sub: payload.sub,
        email: payload.email,
        name: payload.name,
        role: payload.role,
        isAdmin: payload.isAdmin === true,
      };
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'Invalid token';
      throw new Error(reason);
    }
  }

  registerClient(socketId: string, userId: string, role: string) {
    this.connectedClients.set(socketId, { userId, role });
  }

  unregisterClient(socketId: string) {
    this.connectedClients.delete(socketId);
  }
}
