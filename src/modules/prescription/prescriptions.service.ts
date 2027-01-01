import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, eq, sql } from 'drizzle-orm';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { createEvent } from '../../common/events/event-bus';
import { OutboxService } from '../../common/events/outbox';
import { type Database, InjectDb } from '../../database/database.module';
import { appointments, prescriptions } from '../../database/schema';
import { appointmentNotFound } from '../booking/appointment-changes.errors';
import { isCompleted } from '../booking/appointment-status';
import { toPdfAndImage } from './prescription-file';
import { PrescriptionErrors } from './prescription.errors';
import {
  PRESCRIPTION_ISSUED,
  type PrescriptionIssuedEvent,
} from './prescription.events';
import type { DownloadDto, PrescriptionFormat } from './prescriptions.dto';

export const LINK_MINUTES = 5;

const FILES = {
  pdf: {
    data: prescriptions.pdf,
    name: 'prescription.pdf',
    type: 'application/pdf',
  },
  image: {
    data: prescriptions.image,
    name: 'prescription.jpg',
    type: 'image/jpeg',
  },
};

@Injectable()
export class PrescriptionsService {
  private readonly logger = new Logger(PrescriptionsService.name);
  private readonly secret: string;

  constructor(
    @InjectDb() private readonly db: Database,
    private readonly outbox: OutboxService,
    config: ConfigService,
  ) {
    this.secret = config.getOrThrow<string>('JWT_ACCESS_SECRET');
  }

  /** Admin only: adds the prescription and tells the patient about it. */
  async attach(appointmentId: string, file: Buffer) {
    const files = await toPdfAndImage(file);

    const prescriptionId = await this.db.transaction(async (tx) => {
      const [appointment] = await tx
        .select({
          userId: appointments.userId,
          completed: sql<boolean>`${isCompleted}`,
        })
        .from(appointments)
        .where(eq(appointments.id, appointmentId))
        .for('update');
      if (!appointment) throw appointmentNotFound();
      if (!appointment.completed) {
        throw PrescriptionErrors.appointmentNotCompleted();
      }

      const [saved] = await tx
        .insert(prescriptions)
        .values({ appointmentId, ...files })
        .onConflictDoNothing()
        .returning({ id: prescriptions.id });
      if (!saved) throw PrescriptionErrors.alreadyIssued();

      const event: PrescriptionIssuedEvent = createEvent(PRESCRIPTION_ISSUED, {
        prescriptionId: saved.id,
        appointmentId,
        userId: appointment.userId,
      });
      await this.outbox.add(tx, event);
      return saved.id;
    });

    this.logger.log(
      `Admin: prescription ${prescriptionId} was added to appointment ${appointmentId}`,
    );
    return { id: prescriptionId, appointmentId };
  }

  /** The Download button: a link that works for a few minutes, for this patient only. */
  async createLink(
    userId: string,
    appointmentId: string,
    format: PrescriptionFormat,
  ) {
    const [prescription] = await this.db
      .select({ id: prescriptions.id })
      .from(prescriptions)
      .innerJoin(appointments, eq(appointments.id, prescriptions.appointmentId))
      .where(ownPrescription(userId, appointmentId));
    if (!prescription) throw PrescriptionErrors.notFound();

    const expires = Date.now() + LINK_MINUTES * 60_000;
    const query = new URLSearchParams({
      format,
      expires: String(expires),
      signature: this.sign(userId, appointmentId, format, expires),
    });
    return {
      url: `/api/appointments/${appointmentId}/prescription/file?${query.toString()}`,
      fileName: FILES[format].name,
      expiresAt: new Date(expires),
    };
  }

  /**
   * The link is not enough: the patient must be signed in too. `userId` comes from the
   * access token and is part of the signature, so for anyone else the link is wrong.
   */
  async download(userId: string, appointmentId: string, link: DownloadDto) {
    const { format, expires, signature } = link;
    const expected = this.sign(userId, appointmentId, format, expires);
    if (!sameText(signature, expected)) throw PrescriptionErrors.notFound();
    if (expires <= Date.now()) throw PrescriptionErrors.linkExpired();

    const { data, name, type } = FILES[format];
    const [file] = await this.db
      .select({ data })
      .from(prescriptions)
      .innerJoin(appointments, eq(appointments.id, prescriptions.appointmentId))
      .where(ownPrescription(userId, appointmentId));
    if (!file) throw PrescriptionErrors.notFound();
    return { data: file.data, name, type };
  }

  private sign(
    userId: string,
    appointmentId: string,
    format: PrescriptionFormat,
    expires: number,
  ): string {
    return createHmac('sha256', this.secret)
      .update(
        ['prescription', userId, appointmentId, format, expires].join(':'),
      )
      .digest('base64url');
  }
}

function ownPrescription(userId: string, appointmentId: string) {
  return and(
    eq(appointments.id, appointmentId),
    eq(appointments.userId, userId),
    isCompleted,
  );
}

/** Compares without showing, through the time it takes, how much was right. */
function sameText(a: string, b: string): boolean {
  const [left, right] = [Buffer.from(a), Buffer.from(b)];
  return left.length === right.length && timingSafeEqual(left, right);
}
