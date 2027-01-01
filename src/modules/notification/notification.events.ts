import type { DomainEvent } from '../../common/events/event-bus';

export const APPOINTMENT_CANCELLED = 'appointment.cancelled';

/** Published by AppointmentChangesService (BOOK-6). Only the fields the inbox reads. */
export type AppointmentCancelledEvent = DomainEvent<
  typeof APPOINTMENT_CANCELLED,
  {
    appointmentId: string;
    userId: string;
    startsAt: string;
    outcome: 'FREE_CANCELLATION' | 'NO_REFUND';
    refundId: string | null;
  }
>;
