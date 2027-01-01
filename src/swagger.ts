import type { INestApplication } from '@nestjs/common';
import { ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { RouteParamtypes } from '@nestjs/common/enums/route-paramtypes.enum';
import { ModulesContainer } from '@nestjs/core';
import {
  ApiBody,
  ApiHeader,
  ApiQuery,
  ApiTags,
  DocumentBuilder,
  type SchemaObject,
  SwaggerModule,
} from '@nestjs/swagger';
import { z } from 'zod';
import { ZodValidationPipe } from './common/pipes/zod.pipe';
import { GUEST_TOKEN_HEADER } from './modules/auth/guest-sessions.service';

/** Where the docs page is: http://localhost:5000/api/docs */
export const DOCS_PATH = 'api/docs';

/**
 * Adds the Swagger page. Our controllers check their input with zod
 * (ZodValidationPipe), which Swagger cannot read by itself. So before Swagger
 * builds the page, we turn every zod schema into the format Swagger understands.
 */
export function setupSwagger(app: INestApplication) {
  for (const controller of allControllers(app)) {
    describeController(controller);
  }

  const config = new DocumentBuilder()
    .setTitle('DOCURA API')
    .setDescription(
      'Click "Authorize" to send a sign-in access token or a guest token with every request.',
    )
    .setVersion('1.0')
    .addBearerAuth(undefined, 'bearer')
    .addApiKey(
      { type: 'apiKey', in: 'header', name: GUEST_TOKEN_HEADER },
      'guest',
    )
    // Either token works: Swagger sends the one you filled in.
    .addSecurityRequirements('bearer')
    .addSecurityRequirements('guest')
    .build();

  const document = SwaggerModule.createDocument(app, config);
  SwaggerModule.setup(DOCS_PATH, app, document);
}

function allControllers(app: INestApplication) {
  const controllers: (new (...args: never[]) => object)[] = [];
  for (const module of app.get(ModulesContainer).values()) {
    for (const wrapper of module.controllers.values()) {
      controllers.push(wrapper.metatype as (typeof controllers)[number]);
    }
  }
  return controllers;
}

// Tests can build the app more than once, so each controller is described once.
const described = new WeakSet<object>();

function describeController(controller: new (...args: never[]) => object) {
  if (described.has(controller)) return;
  described.add(controller);

  // Groups the endpoints on the page: AuthController -> "Auth".
  ApiTags(controller.name.replace('Controller', ''))(controller);

  const prototype = controller.prototype as Record<string, unknown>;
  for (const methodName of Object.getOwnPropertyNames(prototype)) {
    const descriptor = Object.getOwnPropertyDescriptor(prototype, methodName);
    if (methodName === 'constructor' || !descriptor) continue;

    // What Nest saved about @Body(...) and @Query(...) of this method.
    const parameters = (Reflect.getMetadata(
      ROUTE_ARGS_METADATA,
      controller,
      methodName,
    ) ?? {}) as Record<string, { data?: string; pipes?: unknown[] }>;

    for (const [key, parameter] of Object.entries(parameters)) {
      const type: RouteParamtypes = Number(key.split(':')[0]); // the key looks like "3:0"

      // Swagger marks @Headers(...) as required, but our code checks them itself.
      if (type === RouteParamtypes.HEADERS && parameter.data) {
        ApiHeader({ name: parameter.data, required: false })(
          prototype,
          methodName,
          descriptor,
        );
      }

      const pipe = parameter.pipes?.find(
        (p): p is ZodValidationPipe<z.ZodType> =>
          p instanceof ZodValidationPipe,
      );
      if (!pipe) continue;

      const schema = toOpenApi(pipe.schema);
      if (type === RouteParamtypes.BODY) {
        ApiBody({ schema })(prototype, methodName, descriptor);
      }
      if (type === RouteParamtypes.QUERY) {
        addQueryFields(
          schema,
          parameter.data,
          prototype,
          methodName,
          descriptor,
        );
      }
    }
  }
}

/** One field per query parameter, so the page shows a box for each. */
function addQueryFields(
  schema: OpenApiSchema,
  name: string | undefined,
  prototype: object,
  methodName: string,
  descriptor: PropertyDescriptor,
) {
  // @Query('q', pipe) checks one field.
  if (name) {
    ApiQuery({ name, schema, required: false })(
      prototype,
      methodName,
      descriptor,
    );
    return;
  }
  // @Query(pipe) checks all of them.
  for (const [field, fieldSchema] of Object.entries(schema.properties ?? {})) {
    ApiQuery({
      name: field,
      schema: fieldSchema,
      required: schema.required?.includes(field) ?? false,
    })(prototype, methodName, descriptor);
  }
}

type OpenApiSchema = SchemaObject & {
  properties?: Record<string, SchemaObject>;
};

function toOpenApi(schema: z.ZodType): OpenApiSchema {
  return z.toJSONSchema(schema, {
    target: 'openapi-3.0',
    io: 'input', // what the user sends, before zod changes it
    unrepresentable: 'any',
  }) as OpenApiSchema;
}
