import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { mkdir, readFile, unlink, writeFile } from 'fs/promises';
import { dirname, join } from 'path';
import { decompressBufferIfNeeded } from '../ged/compression.util';
import { DEFAULT_GED_BUCKET_RAW } from '../ged/ged.constants';
import { MinioService } from '../ged/minio.service';
import type { CompanyLogo } from '../generated/prisma/client';
import {
  BYTES_PER_MEGABYTE,
  COMPANY_LOGO_ALLOWED_MIME_TYPES,
  COMPANY_LOGO_MAX_FILE_SIZE_BYTES,
  COMPANY_LOGO_PREVIEW_URL_TTL_SECONDS,
  LOCAL_GED_STORAGE_SEGMENTS,
} from './company-settings.constants';

export interface StoredObjectRef {
  bucket: string | null;
  objectKey: string | null;
  storagePath: string | null;
}

export interface LogoBinarySource extends StoredObjectRef {
  originalName: string;
  mimeType: string;
  compressionAlgo: CompanyLogo['compressionAlgo'];
}

export function isMissingObjectError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }
  const name = 'name' in error ? String(error.name) : '';
  const message = error instanceof Error ? error.message : String(error);
  return (
    name === 'NoSuchKey' ||
    name === 'NotFound' ||
    /specified key does not exist/i.test(message)
  );
}

export function extractObjectVersion(pathLike?: string | null): number {
  if (!pathLike) return 1;
  const match = pathLike.match(/\/v(\d+)\//);
  return match ? Number(match[1]) : 1;
}

export function toDataUri(binary: { mimeType: string; buffer: Buffer }) {
  return `data:${binary.mimeType};base64,${binary.buffer.toString('base64')}`;
}

@Injectable()
export class CompanyLogoStorageService {
  constructor(private readonly minioService: MinioService) {}

  assertLogoFile(file?: Express.Multer.File) {
    if (!file) {
      throw new BadRequestException('Aucun fichier reçu. Champ attendu: file');
    }
    if (
      !COMPANY_LOGO_ALLOWED_MIME_TYPES.includes(
        file.mimetype as (typeof COMPANY_LOGO_ALLOWED_MIME_TYPES)[number],
      )
    ) {
      throw new BadRequestException(
        `Type MIME non autorisé: ${file.mimetype}. Autorisés: ${COMPANY_LOGO_ALLOWED_MIME_TYPES.join(', ')}`,
      );
    }
    if (file.size > COMPANY_LOGO_MAX_FILE_SIZE_BYTES) {
      throw new BadRequestException(
        `Fichier trop volumineux (max ${COMPANY_LOGO_MAX_FILE_SIZE_BYTES / BYTES_PER_MEGABYTE} Mo)`,
      );
    }
  }

  async persist(objectKey: string, file: Express.Multer.File) {
    const storedBuffer = file.buffer;
    let bucket: string | null = null;
    let persistedObjectKey: string | null = null;
    let storagePath: string | null = null;

    if (this.minioService.isEnabled()) {
      bucket = DEFAULT_GED_BUCKET_RAW;
      persistedObjectKey = objectKey;
      await this.minioService.putObject({
        bucket,
        key: objectKey,
        body: storedBuffer,
        contentType: file.mimetype,
      });
    } else {
      storagePath = join(
        process.cwd(),
        ...LOCAL_GED_STORAGE_SEGMENTS,
        objectKey,
      );
      await mkdir(dirname(storagePath), { recursive: true });
      await writeFile(storagePath, storedBuffer);
    }

    return {
      bucket,
      objectKey: persistedObjectKey,
      storagePath,
      originalSize: file.size,
      compressedSize: storedBuffer.length,
      compressionAlgo: 'NONE' as const,
    };
  }

  async read(logo: LogoBinarySource) {
    let storedBuffer: Buffer;
    if (logo.bucket && logo.objectKey && this.minioService.isEnabled()) {
      try {
        storedBuffer = await this.minioService.getObjectAsBuffer({
          bucket: logo.bucket,
          key: logo.objectKey,
        });
      } catch (error) {
        if (isMissingObjectError(error)) {
          throw new NotFoundException('Fichier logo indisponible');
        }
        throw error;
      }
    } else if (logo.storagePath) {
      storedBuffer = await readFile(logo.storagePath);
    } else {
      throw new NotFoundException('Fichier logo indisponible');
    }

    return {
      originalName: logo.originalName,
      mimeType: logo.mimeType,
      buffer: decompressBufferIfNeeded(storedBuffer, logo.compressionAlgo),
    };
  }

  async remove(logo: StoredObjectRef) {
    if (logo.bucket && logo.objectKey && this.minioService.isEnabled()) {
      await this.minioService.removeObject({
        bucket: logo.bucket,
        key: logo.objectKey,
      });
      return;
    }

    if (logo.storagePath) {
      await unlink(logo.storagePath).catch(() => undefined);
    }
  }

  async buildPreviewUrl(
    logo: {
      bucket: string | null;
      objectKey: string | null;
      mimeType: string;
      compressionAlgo: CompanyLogo['compressionAlgo'] | null;
    },
    relativeUrl: string,
  ): Promise<string> {
    if (logo.bucket && logo.objectKey && this.minioService.isEnabled()) {
      try {
        const isGzip = logo.compressionAlgo === 'GZIP';
        return await this.minioService.getSignedDownloadUrl({
          bucket: logo.bucket,
          key: logo.objectKey,
          expiresInSeconds: COMPANY_LOGO_PREVIEW_URL_TTL_SECONDS,
          ...(isGzip ? {} : { responseContentType: logo.mimeType }),
          inline: true,
        });
      } catch {
        return this.toAbsoluteApiUrl(relativeUrl);
      }
    }

    return this.toAbsoluteApiUrl(relativeUrl);
  }

  private toAbsoluteApiUrl(path: string): string {
    const base = (
      process.env.PUBLIC_API_URL ??
      `http://localhost:${process.env.PORT ?? 3000}`
    ).replace(/\/$/, '');
    return `${base}${path.startsWith('/') ? path : `/${path}`}`;
  }
}
