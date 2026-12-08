import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuditService } from '../common/audit.service';
import type { CompanyProfile, Prisma } from '../generated/prisma/client';
import { GedPathsService } from '../ged/ged-paths.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  CompanyLogoStorageService,
  extractObjectVersion,
  isMissingObjectError,
  toDataUri,
} from './company-logo-storage.service';
import { CompanySettingsRecordService } from './company-settings-record.service';
import {
  CompanyProfileResponseDto,
  CreateCompanyProfileDto,
  UpdateCompanyProfileDto,
} from './dto/company-profile.dto';

const DEFAULT_PROFILE_LOGO_NAME = 'logo';
const DEFAULT_PROFILE_LOGO_MIME_TYPE = 'image/png';

function hasProfileLogo(profile: CompanyProfile) {
  return Boolean(profile.logoObjectKey || profile.logoStoragePath);
}

function profileLogoRef(profile: CompanyProfile) {
  return {
    bucket: profile.logoBucket,
    objectKey: profile.logoObjectKey,
    storagePath: profile.logoStoragePath,
  };
}

@Injectable()
export class CompanyProfilesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly gedPathsService: GedPathsService,
    private readonly auditService: AuditService,
    private readonly record: CompanySettingsRecordService,
    private readonly storage: CompanyLogoStorageService,
  ) {}

  async list() {
    const existing = await this.prisma.companyProfile.findMany({
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
    });
    if (existing.length > 0) {
      return existing;
    }

    const settings = await this.record.ensure();
    const created = await this.prisma.companyProfile.create({
      data: {
        companyName: settings.companyName,
        nif: settings.siret,
        stat: settings.vatNumber,
        addressLine: settings.addressLine,
        city: settings.city,
        postalCode: settings.postalCode,
        country: settings.country,
        iban: settings.iban,
        mobileMoney: settings.mobileMoney,
        isDefault: true,
      },
    });
    return [created];
  }

  async create(dto: CreateCompanyProfileDto, userId?: string) {
    const hasDefault = await this.prisma.companyProfile.findFirst({
      where: { isDefault: true },
      select: { id: true },
    });
    const makeDefault = dto.isDefault === true || !hasDefault;
    const created = await this.prisma.$transaction(async (tx) => {
      if (makeDefault) {
        await tx.companyProfile.updateMany({
          where: { isDefault: true },
          data: { isDefault: false },
        });
      }
      return tx.companyProfile.create({
        data: {
          companyName: dto.companyName,
          nif: dto.nif ?? null,
          stat: dto.stat ?? null,
          phone: dto.phone ?? null,
          email: dto.email ?? null,
          addressLine: dto.addressLine ?? null,
          city: dto.city ?? null,
          postalCode: dto.postalCode ?? null,
          country: dto.country ?? null,
          iban: dto.iban ?? null,
          mobileMoney: dto.mobileMoney ?? null,
          isDefault: makeDefault,
        },
      });
    });

    if (makeDefault) {
      await this.syncDefaultProfile(created);
    }
    await this.audit(userId, created.id, 'Société créée', {
      ...(dto as object),
      isDefault: makeDefault,
    });
    await this.record.invalidateCache();
    return this.toResponse(created);
  }

  async update(id: string, dto: UpdateCompanyProfileDto, userId?: string) {
    const current = await this.require(id);
    if (dto.isDefault === false && current.isDefault) {
      throw new BadRequestException(
        'Choisissez une autre société par défaut avant de retirer celle-ci.',
      );
    }
    const makeDefault = dto.isDefault === true;
    const updated = await this.prisma.$transaction(async (tx) => {
      if (makeDefault) {
        await tx.companyProfile.updateMany({
          where: { isDefault: true, id: { not: id } },
          data: { isDefault: false },
        });
      }
      return tx.companyProfile.update({
        where: { id },
        data: {
          ...(dto.companyName !== undefined
            ? { companyName: dto.companyName }
            : {}),
          ...(dto.nif !== undefined ? { nif: dto.nif } : {}),
          ...(dto.stat !== undefined ? { stat: dto.stat } : {}),
          ...(dto.phone !== undefined ? { phone: dto.phone } : {}),
          ...(dto.email !== undefined ? { email: dto.email } : {}),
          ...(dto.addressLine !== undefined
            ? { addressLine: dto.addressLine }
            : {}),
          ...(dto.city !== undefined ? { city: dto.city } : {}),
          ...(dto.postalCode !== undefined
            ? { postalCode: dto.postalCode }
            : {}),
          ...(dto.country !== undefined ? { country: dto.country } : {}),
          ...(dto.iban !== undefined ? { iban: dto.iban } : {}),
          ...(dto.mobileMoney !== undefined
            ? { mobileMoney: dto.mobileMoney }
            : {}),
          ...(dto.isDefault !== undefined
            ? { isDefault: dto.isDefault === true }
            : {}),
        },
      });
    });

    if (updated.isDefault) {
      await this.syncDefaultProfile(updated);
    }
    await this.audit(userId, updated.id, 'Société mise à jour', {
      ...(dto as object),
    });
    await this.record.invalidateCache();
    return this.toResponse(updated);
  }

  async setDefault(id: string, userId?: string) {
    await this.require(id);
    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.companyProfile.updateMany({
        where: { isDefault: true },
        data: { isDefault: false },
      });
      return tx.companyProfile.update({
        where: { id },
        data: { isDefault: true },
      });
    });
    await this.syncDefaultProfile(updated);
    await this.audit(userId, updated.id, 'Société définie par défaut', {
      isDefault: true,
    });
    await this.record.invalidateCache();
    return this.toResponse(updated);
  }

  async remove(id: string, userId?: string) {
    const current = await this.require(id);
    const count = await this.prisma.companyProfile.count();
    if (count <= 1) {
      throw new BadRequestException(
        'Au moins une société doit rester enregistrée.',
      );
    }

    const replacement = current.isDefault
      ? await this.prisma.companyProfile.findFirst({
          where: { id: { not: id } },
          orderBy: { createdAt: 'asc' },
        })
      : null;

    await this.prisma.$transaction(async (tx) => {
      if (replacement) {
        await tx.companyProfile.update({
          where: { id: replacement.id },
          data: { isDefault: true },
        });
      }
      await tx.companyProfile.delete({ where: { id } });
    });

    await this.storage.remove(profileLogoRef(current));

    if (replacement) {
      const nextDefault = await this.prisma.companyProfile.findUnique({
        where: { id: replacement.id },
      });
      if (nextDefault) {
        await this.syncDefaultProfile(nextDefault);
      }
    }
    await this.audit(userId, id, 'Société supprimée', { deleted: true });
    await this.record.invalidateCache();
    return { id, deleted: true };
  }

  async upsertLogo(id: string, file: Express.Multer.File, userId?: string) {
    this.storage.assertLogoFile(file);
    const profile = await this.require(id);
    const version = hasProfileLogo(profile)
      ? extractObjectVersion(profile.logoObjectKey ?? profile.logoStoragePath) +
        1
      : 1;

    const objectKey = this.gedPathsService.buildObjectKey({
      domain: 'admin',
      entityType: 'company-profile',
      entityId: profile.id,
      documentType: 'logo',
      originalFileName: file.originalname,
      version,
    });

    const stored = await this.storage.persist(objectKey, file);
    if (hasProfileLogo(profile)) {
      await this.storage.remove(profileLogoRef(profile));
    }

    const updated = await this.prisma.companyProfile.update({
      where: { id: profile.id },
      data: {
        logoOriginalName: file.originalname,
        logoMimeType: file.mimetype,
        logoBucket: stored.bucket,
        logoObjectKey: stored.objectKey,
        logoStoragePath: stored.storagePath,
        logoOriginalSize: stored.originalSize,
        logoCompressedSize: stored.compressedSize,
        logoCompressionAlgo: stored.compressionAlgo,
      },
    });

    await this.audit(userId, updated.id, 'Logo société mis à jour', {
      logo: file.originalname,
    });
    await this.record.invalidateCache();
    return this.toResponse(updated);
  }

  async deleteLogo(id: string, userId?: string) {
    const profile = await this.require(id);
    if (!hasProfileLogo(profile)) {
      throw new NotFoundException('Aucun logo pour cette société');
    }
    await this.storage.remove(profileLogoRef(profile));
    const updated = await this.prisma.companyProfile.update({
      where: { id },
      data: {
        logoOriginalName: null,
        logoMimeType: null,
        logoBucket: null,
        logoObjectKey: null,
        logoStoragePath: null,
        logoOriginalSize: null,
        logoCompressedSize: null,
        logoCompressionAlgo: null,
      },
    });
    await this.audit(userId, id, 'Logo société supprimé', { logo: null });
    await this.record.invalidateCache();
    return this.toResponse(updated);
  }

  async getLogoBinary(id: string) {
    const profile = await this.require(id);
    return this.readLogoBinary(profile);
  }

  async resolveDefaultLogoDataUri(): Promise<string | null> {
    const profiles = await this.prisma.companyProfile.findMany({
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
    });
    const profile = profiles.find((item) => item.isDefault) ?? profiles[0];
    if (!profile || !hasProfileLogo(profile)) {
      return null;
    }
    try {
      return toDataUri(await this.readLogoBinary(profile));
    } catch (error) {
      if (error instanceof NotFoundException || isMissingObjectError(error)) {
        return null;
      }
      throw error;
    }
  }

  async toResponse(
    profile: CompanyProfile,
  ): Promise<CompanyProfileResponseDto> {
    const logoUrl = hasProfileLogo(profile)
      ? `/company-settings/profiles/${profile.id}/logo`
      : null;
    const logoPreviewUrl = logoUrl
      ? await this.storage.buildPreviewUrl(
          {
            bucket: profile.logoBucket,
            objectKey: profile.logoObjectKey,
            mimeType: profile.logoMimeType ?? DEFAULT_PROFILE_LOGO_MIME_TYPE,
            compressionAlgo: profile.logoCompressionAlgo,
          },
          logoUrl,
        )
      : null;

    return {
      id: profile.id,
      companyName: profile.companyName,
      nif: profile.nif,
      stat: profile.stat,
      phone: profile.phone,
      email: profile.email,
      addressLine: profile.addressLine,
      city: profile.city,
      postalCode: profile.postalCode,
      country: profile.country,
      iban: profile.iban,
      mobileMoney: profile.mobileMoney,
      isDefault: profile.isDefault,
      logoUrl,
      logoPreviewUrl,
      createdAt: profile.createdAt,
      updatedAt: profile.updatedAt,
    };
  }

  private async require(id: string) {
    const profile = await this.prisma.companyProfile.findUnique({
      where: { id },
    });
    if (!profile) {
      throw new NotFoundException('Société introuvable');
    }
    return profile;
  }

  private async syncDefaultProfile(profile: CompanyProfile) {
    const settings = await this.record.ensure();
    await this.prisma.companySetting.update({
      where: { id: settings.id },
      data: {
        companyName: profile.companyName,
        siret: profile.nif,
        vatNumber: profile.stat,
        addressLine: profile.addressLine,
        city: profile.city,
        postalCode: profile.postalCode,
        country: profile.country,
        iban: profile.iban,
        mobileMoney: profile.mobileMoney,
      },
    });
  }

  private async audit(
    userId: string | undefined,
    entityId: string,
    details: string,
    changes: Record<string, unknown>,
  ) {
    if (!userId) return;
    await this.auditService.log({
      entityType: 'CompanyProfile',
      entityId,
      action: 'COMPANY_SETTINGS_UPDATED',
      userId,
      changes: changes as Prisma.InputJsonObject,
      details,
    });
  }

  private async readLogoBinary(profile: CompanyProfile) {
    if (!profile.logoMimeType || !hasProfileLogo(profile)) {
      throw new NotFoundException('Aucun logo pour cette société');
    }
    return this.storage.read({
      ...profileLogoRef(profile),
      originalName: profile.logoOriginalName ?? DEFAULT_PROFILE_LOGO_NAME,
      mimeType: profile.logoMimeType,
      compressionAlgo: profile.logoCompressionAlgo ?? 'NONE',
    });
  }
}
