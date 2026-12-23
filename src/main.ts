import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { DOCS_PATH, setupSwagger } from './swagger';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, {
    rawBody: true, // the Stripe webhook checks its signature against the raw body
  });
  app.enableShutdownHooks();
  const port = process.env.PORT ?? 5000;
  // The docs page is for building the app, so it is off in production.
  if (process.env.NODE_ENV !== 'production') {
    setupSwagger(app);
    console.log(`API docs: http://localhost:${port}/${DOCS_PATH}`);
  }
  await app.listen(port, () => {
    console.log('Server is running on port', port);
  });
}
void bootstrap();
