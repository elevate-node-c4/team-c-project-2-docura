import {
  type ArgumentsHost,
  BadRequestException,
  HttpStatus,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { AppException } from './app.exception';
import { AllExceptionsFilter } from './all-exceptions.filter';

function run(exception: unknown) {
  const response = {
    headersSent: false,
    statusCode: 0,
    body: undefined as unknown,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(body: unknown) {
      this.body = body;
      return this;
    },
  };
  const host = {
    switchToHttp: () => ({
      getResponse: () => response,
      getRequest: () => ({ method: 'POST', path: '/api/auth/register' }),
    }),
  } as unknown as ArgumentsHost;
  new AllExceptionsFilter().catch(exception, host);
  return response;
}

describe('AllExceptionsFilter', () => {
  let logged: string[];

  beforeEach(() => {
    logged = [];
    jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation((message: unknown, stack?: unknown) => {
        logged.push(
          `${String(message)}\n${typeof stack === 'string' ? stack : ''}`,
        );
      });
  });
  afterEach(() => jest.restoreAllMocks());

  it('passes AppException bodies through unchanged', () => {
    const res = run(
      new AppException(
        HttpStatus.CONFLICT,
        'EMAIL_ALREADY_REGISTERED',
        'Taken',
        {
          field: 'email',
        },
      ),
    );
    expect(res.statusCode).toBe(409);
    expect(res.body).toEqual({
      statusCode: 409,
      code: 'EMAIL_ALREADY_REGISTERED',
      message: 'Taken',
      errors: [
        { field: 'email', message: 'Taken', code: 'EMAIL_ALREADY_REGISTERED' },
      ],
    });
  });

  it("gives Nest's own errors the same shape with a code", () => {
    expect(run(new NotFoundException('Cannot GET /nope')).body).toEqual({
      statusCode: 404,
      code: 'NOT_FOUND',
      message: 'Cannot GET /nope',
    });
    expect(
      run(new BadRequestException('Validation failed (uuid is expected)')).body,
    ).toEqual({
      statusCode: 400,
      code: 'BAD_REQUEST',
      message: 'Validation failed (uuid is expected)',
    });
  });

  it('keeps field errors when an error body has no code of its own', () => {
    const errors = [
      {
        field: 'email',
        message: 'Invalid email address',
        code: 'invalid_format',
      },
    ];
    expect(
      run(
        new BadRequestException({
          statusCode: 400,
          message: 'Validation failed',
          errors,
        }),
      ).body,
    ).toEqual({
      statusCode: 400,
      code: 'BAD_REQUEST',
      message: 'Validation failed',
      errors,
    });
  });

  it('hides unexpected errors behind a generic 500 and logs them', () => {
    const res = run(
      new TypeError("Cannot read properties of undefined (reading 'id')"),
    );
    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({
      statusCode: 500,
      code: 'INTERNAL_ERROR',
      message:
        'Something went wrong on our side. Please try again in a moment.',
    });
    expect(logged.join()).toContain(
      'POST /api/auth/register failed: TypeError',
    );
  });

  it('never logs the parameters of a failed SQL query', () => {
    const pgError = Object.assign(
      new Error(
        'duplicate key value violates unique constraint "users_email_unique"',
      ),
      { code: '23505' },
    );
    const drizzleError = new Error(
      'Failed query: insert into "users" ("email", "password_hash") values ($1, $2)\nparams: sara@example.com,$2b$12$abcdefghijklmnopqrstuv',
      { cause: pgError },
    );
    const res = run(drizzleError);
    expect(res.statusCode).toBe(500);
    const log = logged.join('\n');
    expect(log).toContain('users_email_unique');
    expect(log).toContain('code 23505');
    expect(log).not.toContain('sara@example.com');
    expect(log).not.toContain('$2b$12$');
    expect(JSON.stringify(res.body)).not.toContain('users');
  });
});
