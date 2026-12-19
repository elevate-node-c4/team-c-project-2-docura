import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { CatalogCache } from './catalog-cache.service';
import { CatalogController } from './catalog.controller';
import { CatalogService } from './catalog.service';

@Module({
  imports: [AuthModule],
  controllers: [CatalogController],
  providers: [CatalogCache, CatalogService],
  exports: [CatalogCache],
})
export class CatalogModule {}
