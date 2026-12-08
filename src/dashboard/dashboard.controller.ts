import { DashboardPlanningService } from './dashboard-planning.service';
import { DashboardWorkshopQueueService } from './dashboard-workshop-queue.service';
import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { DashboardService } from './dashboard.service';
import { DashboardDto, PlanningCalendarResponse } from './dto/dashboard.dto';

@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
@Controller('dashboard')
export class DashboardController {
  constructor(
    private readonly dashboardService: DashboardService,
    private readonly workshopQueueService: DashboardWorkshopQueueService,
    private readonly planningService: DashboardPlanningService,
  ) {}

  @Get()
  async getDashboard(
    @Query('days') days: string = '30',
  ): Promise<DashboardDto> {
    const daysNumber = Math.min(Math.max(parseInt(days) || 30, 1), 365);
    return this.dashboardService.getDashboard(daysNumber);
  }

  @Get('kpis')
  async getKpis(@Query('days') days: string = '30') {
    const daysNumber = Math.min(Math.max(parseInt(days) || 30, 1), 365);
    return this.dashboardService.getKpis(daysNumber);
  }

  @Get('revenue')
  async getRevenueChart(@Query('months') months: string = '8') {
    const monthsNumber = Math.min(Math.max(parseInt(months) || 8, 1), 24);
    return this.dashboardService.getRevenueChart(monthsNumber);
  }

  @Get('production-orders')
  async getProductionOrders() {
    return this.dashboardService.getProductionOrders();
  }

  @Get('recent-orders')
  async getRecentOrders(@Query('limit') limit: string = '10') {
    const limitNumber = Math.min(Math.max(parseInt(limit) || 10, 1), 100);
    return this.dashboardService.getRecentOrders(limitNumber);
  }

  @Get('alerts')
  async getAlerts() {
    return this.dashboardService.getAlerts();
  }

  @Get('quick-stats')
  async getQuickStats() {
    return this.dashboardService.getQuickStats();
  }

  @Get('queue')
  async getWorkshopQueue() {
    return this.workshopQueueService.getWorkshopQueue();
  }

  @Get('calendar')
  async getPlanningCalendar(
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('types') types?: string,
  ): Promise<PlanningCalendarResponse> {
    return this.planningService.getPlanningCalendar({ from, to, types });
  }

  @Get('calendrier')
  async getPlanningCalendrier(
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('types') types?: string,
  ): Promise<PlanningCalendarResponse> {
    return this.planningService.getPlanningCalendar({ from, to, types });
  }
}
