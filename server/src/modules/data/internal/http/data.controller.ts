import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { SecurityPrincipal } from '../../../../shared-kernel/security/principal.js';
import { ValidationError } from '../../../../shared-kernel/errors/problem.js';
import { CurrentUser, RequirePermission } from '../../../identity/index.js';
import { exportRequestSchema, importPlanSchema } from '../../dto/data.dto.js';
import { MAX_IMPORT_BYTES } from '../domain/tabular.js';
import { ExportService } from '../service/export.service.js';
import { ImportService } from '../service/import.service.js';

/**
 * `/api/v1/imports` (FR-12.2) and `/api/v1/exports` (FR-12.3).
 *
 * The upload is multipart and held in memory, capped at 10 MB by multer before
 * a byte is parsed. Every other body is JSON validated by Zod.
 */
interface UploadedTabularFile {
  readonly originalname: string;
  readonly buffer: Buffer;
  readonly size: number;
}

@Controller()
export class DataController {
  constructor(
    @Inject(ImportService) private readonly imports: ImportService,
    @Inject(ExportService) private readonly exports: ExportService,
  ) {}

  @Post('imports')
  @RequirePermission('import.run')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_IMPORT_BYTES, files: 1 } }))
  async upload(
    @CurrentUser() principal: SecurityPrincipal,
    @UploadedFile() file: UploadedTabularFile | undefined,
  ) {
    if (!file) {
      throw new ValidationError([{ field: 'file', code: 'required', detail: 'Attach a .csv or .xlsx file.' }]);
    }
    return this.imports.upload(principal, file);
  }

  @Get('import-mappings')
  @RequirePermission('import.run')
  async mappings(@CurrentUser() principal: SecurityPrincipal) {
    return this.imports.mappings(principal);
  }

  @Get('imports/:id')
  @RequirePermission('import.run')
  async getImport(@CurrentUser() principal: SecurityPrincipal, @Param('id') id: string) {
    return this.imports.get(principal, id);
  }

  @Post('imports/:id/preview')
  @HttpCode(200)
  @RequirePermission('import.run')
  async preview(@CurrentUser() principal: SecurityPrincipal, @Param('id') id: string, @Body() body: unknown) {
    return this.imports.preview(principal, id, importPlanSchema.parse(body));
  }

  @Post('imports/:id/run')
  @HttpCode(202)
  @RequirePermission('import.run')
  async run(@CurrentUser() principal: SecurityPrincipal, @Param('id') id: string, @Body() body: unknown) {
    return this.imports.run(principal, id, importPlanSchema.parse(body));
  }

  @Post('imports/:id/rollback')
  @HttpCode(200)
  @RequirePermission('import.run')
  async rollback(@CurrentUser() principal: SecurityPrincipal, @Param('id') id: string) {
    return this.imports.rollback(principal, id);
  }

  /** Permission depends on the object exported, so it is checked in the service. */
  @Post('exports')
  @HttpCode(202)
  async requestExport(@CurrentUser() principal: SecurityPrincipal, @Body() body: unknown) {
    return this.exports.request(principal, exportRequestSchema.parse(body));
  }

  @Get('exports/:id')
  async getExport(@CurrentUser() principal: SecurityPrincipal, @Param('id') id: string) {
    return this.exports.get(principal, id);
  }
}
