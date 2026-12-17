import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { currentCorrelationId } from '../events/correlation-id';
import type { ErrorBody } from './app.exception';

/**
 * One error shape for every response (§10.A.3): { statusCode, code, message, errors?,
 * details? }, the same as AppException and ZodValidationPipe already produce.
 *
 * - AppException / ZodValidationPipe bodies (they carry a `code`) pass through as is.
 * - Nest's own errors (unknown route, ParseUUIDPipe, malformed JSON, body too large)
 *   get a `code` derived from the status, e.g. NOT_FOUND.
 * - Anything else is a bug or an outage: the client gets a generic 500 and the server
 *   log gets the details, never stack traces, SQL or secrets in the response.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('ExceptionFilter');

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const response = http.getResponse<Response>();
    const request = http.getRequest<Request>();

    const body =
      exception instanceof HttpException
        ? fromHttpException(exception)
        : this.unexpected(exception, request);

    if (response.headersSent) return;
    response.status(body.statusCode).json(body);
  }

  private unexpected(exception: unknown, request: Request): ErrorBody {
    const id = currentCorrelationId();
    this.logger.error(
      `${request.method} ${request.path} failed${id ? ` (correlationId=${id})` : ''}: ${describe(exception)}`,
      stackFrames(exception),
    );
    return {
      statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
      code: 'INTERNAL_ERROR',
      message:
        'Something went wrong on our side. Please try again in a moment.',
    };
  }
}

function fromHttpException(exception: HttpException): ErrorBody {
  const statusCode = exception.getStatus();
  const response = exception.getResponse();

  if (isErrorBody(response)) return response;

  if (typeof response === 'string') {
    return { statusCode, code: codeFor(statusCode), message: response };
  }

  // An object without our `code`: add one, and keep any field errors or details.
  const { message, errors, details } = response as Partial<
    Record<keyof ErrorBody, unknown>
  >;
  const body: ErrorBody = {
    statusCode,
    code: codeFor(statusCode),
    message: messageOf(message) ?? exception.message,
  };
  if (Array.isArray(errors)) body.errors = errors as ErrorBody['errors'];
  if (typeof details === 'object' && details !== null) {
    body.details = details as ErrorBody['details'];
  }
  return body;
}

function isErrorBody(value: unknown): value is ErrorBody {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as ErrorBody).code === 'string' &&
    typeof (value as ErrorBody).message === 'string'
  );
}

function messageOf(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(String).join('; ');
  return undefined;
}

/** 404 -> NOT_FOUND, 413 -> PAYLOAD_TOO_LARGE, ... */
function codeFor(status: number): string {
  const name = (HttpStatus as unknown as Record<number, string | undefined>)[
    status
  ];
  return name ?? (status >= 500 ? 'INTERNAL_ERROR' : 'REQUEST_FAILED');
}

/**
 * Drizzle wraps database errors as "Failed query: <sql> params: <values>", and the
 * values can be emails or password hashes. Log the database's own error instead.
 */
function describe(exception: unknown): string {
  if (!(exception instanceof Error)) return String(exception);
  const cause = exception.cause;
  if (exception.message.startsWith('Failed query:') && cause instanceof Error) {
    const code = (cause as { code?: unknown }).code;
    return `${cause.name}: ${cause.message}${typeof code === 'string' ? ` (code ${code})` : ''}`;
  }
  return `${exception.name}: ${exception.message}`;
}

/** Only the "at ..." lines: the first stack line repeats the message. */
function stackFrames(exception: unknown): string | undefined {
  if (!(exception instanceof Error) || !exception.stack) return undefined;
  return exception.stack
    .split('\n')
    .filter((line) => line.trimStart().startsWith('at '))
    .join('\n');
}
