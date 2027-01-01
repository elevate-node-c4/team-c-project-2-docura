import { BadRequestException, type PipeTransform } from '@nestjs/common';
import type { z } from 'zod';

export interface ValidationError {
  field: string;
  message: string;
  code: string;
}

/**
 * Validates one parameter against a zod schema and returns the parsed value:
 *
 *   register(@Body(new ZodValidationPipe(registerSchema)) dto: RegisterDto)
 *
 * Failure → 400 { statusCode, code: 'VALIDATION_FAILED', message: 'Validation failed',
 *   errors: [{ field, message, code }] }.
 */
export class ZodValidationPipe<TSchema extends z.ZodType>
  implements PipeTransform<unknown, z.output<TSchema>>
{
  // Not private: the Swagger page reads it (src/swagger.ts).
  constructor(readonly schema: TSchema) {}

  transform(value: unknown): z.output<TSchema> {
    const result = this.schema.safeParse(value);
    if (result.success) return result.data;
    throw new BadRequestException({
      statusCode: 400,
      code: 'VALIDATION_FAILED',
      message: 'Validation failed',
      errors: toValidationErrors(result.error.issues),
    });
  }
}

export function toValidationErrors(
  issues: z.core.$ZodIssue[],
): ValidationError[] {
  return issues.flatMap((issue): ValidationError[] => {
    const field = issue.path.map(String).join('.');
    if (issue.code === 'unrecognized_keys') {
      return issue.keys.map((key) => ({
        field: field ? `${field}.${key}` : key,
        message: 'This field is not allowed',
        code: issue.code,
      }));
    }
    return [{ field, message: issue.message, code: issue.code }];
  });
}
