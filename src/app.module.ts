import {
  type MiddlewareConsumer,
  Module,
  type NestModule,
} from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_FILTER } from '@nestjs/core';
import { AssistantModule } from './modules/assistant/assistant.module';
import { AppController } from './app.controller';
import { AllExceptionsFilter } from './common/errors/all-exceptions.filter';
import { CorrelationIdMiddleware } from './common/events/correlation-id';
import { EventsModule } from './common/events/event-bus';
import { OutboxModule } from './common/events/outbox';
import { validateEnv } from './config/env.validation';
import { DatabaseModule } from './database/database.module';
import { AdminModule } from './modules/admin/admin.module';
import { AskDoctorModule } from './modules/assistant/ask-doctor/ask-doctor.module';
import { AuthModule } from './modules/auth/auth.module';
import { AppointmentChangesModule } from './modules/booking/appointment-changes.module';
import { BookingModule } from './modules/booking/booking.module';
import { CatalogModule } from './modules/catalog/catalog.module';
import { FavoritesModule } from './modules/catalog/favorites/favorites.module';
import { NotificationModule } from './modules/notification/notification.module';
import { PaymentModule } from './modules/payment/payment.module';
import { PrescriptionModule } from './modules/prescription/prescription.module';
import { RedisModule } from './redis/redis.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: 'config/.env.dev',
      validate: validateEnv,
    }),
    DatabaseModule,
    RedisModule,
    EventsModule,
    OutboxModule,
    AuthModule,
    AssistantModule,
    CatalogModule,
    FavoritesModule,
    BookingModule,
    AppointmentChangesModule,
    PaymentModule,
    PrescriptionModule,
    AskDoctorModule,
    NotificationModule,
    AdminModule,
  ],
  controllers: [AppController],
  providers: [{ provide: APP_FILTER, useClass: AllExceptionsFilter }],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(CorrelationIdMiddleware).forRoutes('{*path}');
  }
}
