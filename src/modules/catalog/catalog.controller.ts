import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { z } from 'zod';
import { ZodValidationPipe } from '../../common/pipes/zod.pipe';
import { AuthErrors } from '../auth/auth.errors';
import { type AuthRequest, GuestAllowed } from '../auth/auth.guards';
import { GuestHistoryService } from '../auth/guest-history.service';
import { CatalogService } from './catalog.service';
import {
  type SearchDoctorsDto,
  searchDoctorsSchema,
} from './dto/search-doctors.dto';

const pagination = z.strictObject({
  limit: z.coerce.number().int().min(1).max(50).default(20),
  offset: z.coerce.number().int().min(0).max(100000).default(0),
});
const suggestionQuery = z.strictObject({ q: z.string().max(120).default('') });
const searchSubmission = z.strictObject({
  term: z.string().trim().min(1).max(120),
});

@Controller('api/catalog')
@GuestAllowed()
export class CatalogController {
  constructor(
    private readonly catalog: CatalogService,
    private readonly history: GuestHistoryService,
  ) {}

  @Get('home')
  @Header('Cache-Control', 'no-store')
  home(@Req() request: AuthRequest) {
    return this.catalog.home(verifiedUserId(request));
  }

  @Get('categories')
  categories(
    @Query(new ZodValidationPipe(pagination))
    query: z.output<typeof pagination>,
  ) {
    return this.catalog.categories(query.limit, query.offset);
  }

  @Get('governorates')
  governorates() {
    return this.catalog.governorates();
  }

  @Get('governorates/:id/cities')
  cities(@Param('id', ParseUUIDPipe) governorateId: string) {
    return this.catalog.cities(governorateId);
  }

  @Get('top-doctors')
  @Header('Cache-Control', 'no-store')
  doctors(
    @Query(new ZodValidationPipe(pagination))
    query: z.output<typeof pagination>,
    @Req() request: AuthRequest,
  ) {
    return this.catalog.doctorList(
      query.limit,
      query.offset,
      verifiedUserId(request),
    );
  }

  @Get('doctors')
  searchDoctors(
    @Query(new ZodValidationPipe(searchDoctorsSchema)) query: SearchDoctorsDto,
  ) {
    return this.catalog.searchDoctors(query);
  }

  @Get('articles')
  articles(
    @Query(new ZodValidationPipe(pagination))
    query: z.output<typeof pagination>,
  ) {
    return this.catalog.articles(query.limit, query.offset);
  }

  @Get('articles/:id')
  article(@Param('id', ParseUUIDPipe) id: string) {
    return this.catalog.article(id);
  }

  @Get('search/suggestions')
  suggestions(
    @Query(new ZodValidationPipe(suggestionQuery))
    query: z.output<typeof suggestionQuery>,
  ) {
    return this.catalog.suggestions(query.q);
  }

  @Get('search/history')
  @Header('Cache-Control', 'no-store')
  readHistory(@Req() request: AuthRequest) {
    return this.history.readSearches(historyOwner(request));
  }

  @Post('search/history')
  @HttpCode(204)
  rememberSearch(
    @Req() request: AuthRequest,
    @Body(new ZodValidationPipe(searchSubmission))
    body: z.output<typeof searchSubmission>,
  ) {
    return this.history.rememberSearch(historyOwner(request), body.term);
  }

  @Delete('search/history')
  @HttpCode(204)
  clearHistory(@Req() request: AuthRequest) {
    return this.history.deleteSearches(historyOwner(request));
  }

  @Delete('search/history/:id')
  @HttpCode(204)
  removeSearch(
    @Req() request: AuthRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.history.deleteSearches(historyOwner(request), id);
  }
}

function verifiedUserId(request: AuthRequest) {
  return request.user?.emailVerified ? request.user.userId : undefined;
}

function historyOwner(request: AuthRequest) {
  const userId = verifiedUserId(request);
  if (userId) return { userId };
  if (request.guest) return { guestId: request.guest.id };
  throw AuthErrors.invalidGuestSession();
}
