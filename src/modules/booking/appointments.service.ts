import { Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { createEvent } from '../../common/events/event-bus';
import { OutboxService } from '../../common/events/outbox';
import {
  type Database,
  InjectDb,
  type Transaction,
} from '../../database/database.module';
import {
  appointments,
  clinics,
  doctors,
  specialties,
  users,
} from '../../database/schema';
import {
  type AppointmentBookedEvent,
  BookingEventNames,
} from './booking.events';
import { SlotHoldsService } from './slot-holds.service';

@Injectable()
export class AppointmentsService {
  constructor(
    @InjectDb() private readonly db: Database,
    private readonly holds: SlotHoldsService,
    private readonly outbox: OutboxService,
  ) {}

  /**
   * Turns a paid hold into a confirmed appointment and returns its id. Returns null
   * when the slot can't be booked any more; then the patient must get the money back.
   *
   * The appointment and its event are saved together. The notification, the email and
   * the reminder come later, from the event, so they can never break the booking.
   */
  async book(
    tx: Transaction,
    paid: {
      userId: string;
      holdId: string;
      paymentId: string;
      feePiastres: number;
    },
  ): Promise<string | null> {
    const slot = await this.holds.takePaidSlot(tx, paid.userId, paid.holdId);
    if (!slot) return null;

    const [appointment] = await tx
      .insert(appointments)
      .values({
        userId: paid.userId,
        doctorId: slot.doctorId,
        clinicId: slot.clinicId,
        startsAt: slot.startsAt,
        status: 'confirmed',
        feePiastres: paid.feePiastres, // what a free cancellation gives back (BOOK-6)
      })
      .returning();

    const event: AppointmentBookedEvent = createEvent(
      BookingEventNames.appointmentBooked,
      {
        appointmentId: appointment.id,
        userId: paid.userId,
        doctorId: slot.doctorId,
        clinicId: slot.clinicId,
        startsAt: slot.startsAt.toISOString(),
        paymentId: paid.paymentId,
      },
    );
    await this.outbox.add(tx, event);
    return appointment.id;
  }

  /** What the Done screen, the notification and the email show about an appointment. */
  async details(appointmentId: string) {
    const [row] = await this.db
      .select({
        id: appointments.id,
        status: appointments.status,
        startsAt: appointments.startsAt,
        doctor: {
          id: doctors.id,
          name: doctors.name,
          photoUrl: doctors.photoUrl,
          specialty: specialties.name,
        },
        clinic: { id: clinics.id, name: clinics.name },
        patient: { name: users.name, email: users.email },
      })
      .from(appointments)
      .innerJoin(doctors, eq(doctors.id, appointments.doctorId))
      .innerJoin(specialties, eq(specialties.id, doctors.specialtyId))
      .innerJoin(clinics, eq(clinics.id, appointments.clinicId))
      .innerJoin(users, eq(users.id, appointments.userId))
      .where(eq(appointments.id, appointmentId));
    if (!row) throw new Error(`Appointment ${appointmentId} does not exist`);
    return row;
  }
}

export type AppointmentDetails = Awaited<
  ReturnType<AppointmentsService['details']>
>;

/** "Ahmed Mohamed" → "Dr. Ahmed Mohamed". Some doctors already have it in their name. */
export function doctorTitle(name: string): string {
  return /^dr\b/i.test(name) ? name : `Dr. ${name}`;
}
