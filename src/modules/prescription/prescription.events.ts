import type { DomainEvent } from '../../common/events/event-bus';

export const PRESCRIPTION_ISSUED = 'prescription.issued';

/** Ids only: nothing medical goes into an event. */
export type PrescriptionIssuedEvent = DomainEvent<
  typeof PRESCRIPTION_ISSUED,
  { prescriptionId: string; appointmentId: string; userId: string }
>;
