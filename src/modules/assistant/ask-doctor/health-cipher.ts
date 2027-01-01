import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from 'node:crypto';
import { AppException } from '../../../common/errors/app.exception';

const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12;
const TAG_BYTES = 16;

/**
 * Encrypts medical text before it is saved, so somebody who gets a copy of the database
 * can't read it. The key comes from HEALTH_DATA_SECRET. With another secret, the old
 * questions can't be read anymore.
 */
@Injectable()
export class HealthCipher {
  constructor(private readonly config: ConfigService) {}

  encrypt(text: string): string {
    const iv = randomBytes(IV_BYTES); // new every time: the same text never looks the same
    const cipher = createCipheriv(ALGORITHM, this.key(), iv);
    const data = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64');
  }

  /** Throws when the text was changed or the secret is another one. */
  decrypt(encrypted: string): string {
    const bytes = Buffer.from(encrypted, 'base64');
    const iv = bytes.subarray(0, IV_BYTES);
    const tag = bytes.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
    const data = bytes.subarray(IV_BYTES + TAG_BYTES);

    const decipher = createDecipheriv(ALGORITHM, this.key(), iv, {
      authTagLength: TAG_BYTES,
    });
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString(
      'utf8',
    );
  }

  private key(): Buffer {
    const secret = this.config.get<string>('HEALTH_DATA_SECRET');
    if (!secret) {
      throw new AppException(
        HttpStatus.SERVICE_UNAVAILABLE,
        'ASK_DOCTOR_NOT_CONFIGURED',
        'Ask a doctor is not available right now. Please try again later.',
      );
    }
    return createHash('sha256').update(secret).digest(); // always 32 bytes
  }
}
