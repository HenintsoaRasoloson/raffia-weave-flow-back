import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { CompanyLogo } from '../generated/prisma/client';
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
  COMPANY_LOGO_GED_DOCUMENT_TYPE,
  COMPANY_LOGO_KINDS,
  KIND_TO_PRISMA,
  PRISMA_TO_KIND,
  type CompanyLogoKindParam,
} from './company-settings.constants';
import {
  CompanyLogoResponseDto,
  DeleteCompanyLogoResponseDto,
} from './dto/company-logo-response.dto';

const PRIMARY_KIND: CompanyLogoKindParam = 'primary';
const INVOICE_KIND: CompanyLogoKindParam = 'invoice';

@Injectable()
export class CompanyLogosService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly gedPathsService: GedPathsService,
    private readonly record: CompanySettingsRecordService,
    private readonly storage: CompanyLogoStorageService,
  ) {}

  parseLogoKind(raw: string): CompanyLogoKindParam {
    const kind = raw.trim().toLowerCase() as CompanyLogoKindParam;
    if (!COMPANY_LOGO_KINDS.includes(kind)) {
      throw new BadRequestException(
        `Kind de logo invalide: ${raw}. Attendu: ${COMPANY_LOGO_KINDS.join(', ')}`,
      );
    }
    return kind;
  }

  listBySettings(companySettingId: string) {
    return this.prisma.companyLogo.findMany({ where: { companySettingId } });
  }

  async upsert(
    kindParam: string,
    file: Express.Multer.File,
    userId?: string,
  ): Promise<CompanyLogoResponseDto> {
    const kind = this.parseLogoKind(kindParam);
    this.storage.assertLogoFile(file);

    const settings = await this.record.ensure();
    const existing = await this.findByKind(settings.id, kind);
    const nextVersion =
      (existing
        ? extractObjectVersion(existing.objectKey ?? existing.storagePath)
        : 0) + 1;

    const objectKey = this.gedPathsService.buildObjectKey({
      domain: 'admin',
      entityType: 'company-setting',
      entityId: settings.id,
      documentType: COMPANY_LOGO_GED_DOCUMENT_TYPE[kind],
      originalFileName: file.originalname,
      version: nextVersion,
    });

    const stored = await this.storage.persist(objectKey, file);
    const data = {
      originalName: file.originalname,
      mimeType: file.mimetype,
      bucket: stored.bucket,
      objectKey: stored.objectKey,
      storagePath: stored.storagePath,
      originalSize: stored.originalSize,
      compressedSize: stored.compressedSize,
      compressionAlgo: stored.compressionAlgo,
      uploadedById: userId,
    };

    let saved: CompanyLogo;
    if (existing) {
      await this.storage.remove(existing);
      saved = await this.prisma.companyLogo.update({
        where: { id: existing.id },
        data,
      });
    } else {
      saved = await this.prisma.companyLogo.create({
        data: {
          ...data,
          companySettingId: settings.id,
          kind: KIND_TO_PRISMA[kind],
        },
      });
    }

    await this.record.invalidateCache();
    return this.toResponse(saved);
  }

  async delete(kindParam: string): Promise<DeleteCompanyLogoResponseDto> {
    const kind = this.parseLogoKind(kindParam);
    const settings = await this.record.ensure();
    const existing = await this.requireByKind(settings.id, kind);

    await this.storage.remove(existing);
    await this.prisma.companyLogo.delete({ where: { id: existing.id } });
    await this.record.invalidateCache();

    return { kind, deleted: true };
  }

  async getBinary(kindParam: string) {
    const kind = this.parseLogoKind(kindParam);
    const settings = await this.record.ensure();
    const logo = await this.requireByKind(settings.id, kind);
    return this.storage.read(logo);
  }

  async resolveBinary(kindParam: string) {
    const kind = this.parseLogoKind(kindParam);
    const settings = await this.record.ensure();
    const logos = await this.listBySettings(settings.id);
    const byKind = new Map(logos.map((l) => [PRISMA_TO_KIND[l.kind], l]));

    const direct = byKind.get(kind);
    if (direct) {
      return this.storage.read(direct);
    }

    if (kind !== PRIMARY_KIND) {
      const primary = byKind.get(PRIMARY_KIND);
      if (primary) {
        return this.storage.read(primary);
      }
    }

    return null;
  }

  async resolveDataUri(
    kindParam: CompanyLogoKindParam = INVOICE_KIND,
  ): Promise<string | null> {
    try {
      const binary = await this.resolveBinary(kindParam);
      return binary ? toDataUri(binary) : null;
    } catch (error) {
      if (error instanceof NotFoundException || isMissingObjectError(error)) {
        return null;
      }
      throw error;
    }
  }

  async toResponse(logo: CompanyLogo): Promise<CompanyLogoResponseDto> {
    const kind = PRISMA_TO_KIND[logo.kind];
    const url = `/company-settings/logos/${kind}`;
    return {
      id: logo.id,
      companySettingId: logo.companySettingId,
      kind,
      originalName: logo.originalName,
      mimeType: logo.mimeType,
      bucket: logo.bucket,
      objectKey: logo.objectKey,
      storagePath: logo.storagePath,
      originalSize: logo.originalSize,
      compressedSize: logo.compressedSize,
      compressionAlgo: logo.compressionAlgo,
      uploadedById: logo.uploadedById,
      createdAt: logo.createdAt,
      updatedAt: logo.updatedAt,
      version: extractObjectVersion(logo.objectKey ?? logo.storagePath),
      url,
      previewUrl: await this.storage.buildPreviewUrl(logo, url),
    };
  }

  private findByKind(companySettingId: string, kind: CompanyLogoKindParam) {
    return this.prisma.companyLogo.findUnique({
      where: {
        companySettingId_kind: {
          companySettingId,
          kind: KIND_TO_PRISMA[kind],
        },
      },
    });
  }

  private async requireByKind(
    companySettingId: string,
    kind: CompanyLogoKindParam,
  ) {
    const logo = await this.findByKind(companySettingId, kind);
    if (!logo) {
      throw new NotFoundException(`Aucun logo « ${kind} » configuré`);
    }
    return logo;
  }
}
