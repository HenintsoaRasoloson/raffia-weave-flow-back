import { Module } from '@nestjs/common';
import { AuditModule } from '../common/audit.module';
import { GedModule } from '../ged/ged.module';
import { CompanyLogoStorageService } from './company-logo-storage.service';
import { CompanyLogosService } from './company-logos.service';
import { CompanyProfilesService } from './company-profiles.service';
import { CompanySettingsRecordService } from './company-settings-record.service';
import { CompanySettingsController } from './company-settings.controller';
import { CompanySettingsService } from './company-settings.service';

@Module({
  imports: [GedModule, AuditModule],
  controllers: [CompanySettingsController],
  providers: [
    CompanySettingsService,
    CompanySettingsRecordService,
    CompanyLogoStorageService,
    CompanyLogosService,
    CompanyProfilesService,
  ],
  exports: [CompanySettingsService],
})
export class CompanySettingsModule {}
