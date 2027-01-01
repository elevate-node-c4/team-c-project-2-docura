import {
  bookedNotification,
  cancelledNotification,
  favoritedNotification,
  relativeDayAndTime,
  reminderNotification,
  rescheduledNotification,
} from './notification-texts';

const visit = {
  appointmentId: 'a1',
  doctorName: 'Ahmed Mohamed',
  clinicName: 'CityCare Clinic',
  startsAt: new Date('2025-10-15T12:00:00Z'), // 3 PM in Cairo (summer time)
};

describe('notification texts', () => {
  it('booking: the words of the design', () => {
    const draft = bookedNotification(visit);
    expect(draft.title).toBe('Booking Confirmed');
    expect(draft.body).toBe(
      'Your appointment with Dr. Ahmed Mohamed at CityCare Clinic on 15 October 2025 - 3:00 PM has been confirmed. Please arrive 15 minutes before.',
    );
    expect(draft.params).toEqual({
      doctorName: 'Ahmed Mohamed',
      clinicName: 'CityCare Clinic',
      startsAt: '2025-10-15T12:00:00.000Z',
    });
  });

  it('reminder: the words of the design', () => {
    const draft = reminderNotification(visit, new Date('2025-10-14T12:00:00Z'));
    expect(draft.body).toBe(
      'Reminder: You have an appointment with Dr. Ahmed Mohamed tomorrow at 3:00 PM. Please arrive 15 minutes before.',
    );
  });

  it.each([
    ['2 hours before', '2025-10-15T10:00:00Z', 'today at 3:00 PM'],
    // 11:30 PM UTC on the 14th is already the 15th in Cairo.
    ['after midnight in Cairo', '2025-10-14T23:30:00Z', 'today at 3:00 PM'],
    ['before midnight in Cairo', '2025-10-14T20:30:00Z', 'tomorrow at 3:00 PM'],
    ['days ahead', '2025-10-10T12:00:00Z', 'on 15 October 2025 - 3:00 PM'],
  ])('counts days in Cairo time: %s', (_, now, expected) => {
    expect(relativeDayAndTime(visit.startsAt, new Date(now))).toBe(expected);
  });

  it('favorite: matches the design and never says "Dr. Dr."', () => {
    expect(favoritedNotification('Omar Ahmed')).toMatchObject({
      type: 'doctor.favorited',
      body: 'Dr. Omar Ahmed has been added to favorite',
      params: { doctorName: 'Omar Ahmed' },
    });
    expect(favoritedNotification('Dr. Omar Ahmed').body).toBe(
      'Dr. Omar Ahmed has been added to favorite',
    );
  });

  it('free cancellation: says the refund and how long it takes', () => {
    const draft = cancelledNotification({
      appointmentId: 'a1',
      doctorName: 'Ali Nasser',
      startsAt: visit.startsAt,
      outcome: 'FREE_CANCELLATION',
      refundAmountPiastres: 20000,
    });
    expect(draft.type).toBe('appointment.cancelled');
    expect(draft.body).toContain('Dr. Ali Nasser');
    expect(draft.body).toContain('EGP 200.00');
    expect(draft.body).toContain('5 to 10 business days');
    expect(draft.appointmentId).toBe('a1');
    expect(draft.params).toMatchObject({
      outcome: 'FREE_CANCELLATION',
      refundAmountPiastres: 20000,
    });
  });

  it('late cancellation: says there is no refund', () => {
    const draft = cancelledNotification({
      appointmentId: 'a1',
      doctorName: 'Ali Nasser',
      startsAt: visit.startsAt,
      outcome: 'NO_REFUND',
      refundAmountPiastres: null,
    });
    expect(draft.body).toContain('No refund was issued');
    expect(draft.body).not.toContain('EGP');
  });

  it('free cancellation of a free visit: no fees', () => {
    expect(
      cancelledNotification({
        appointmentId: 'a1',
        doctorName: 'Ali',
        startsAt: visit.startsAt,
        outcome: 'FREE_CANCELLATION',
        refundAmountPiastres: null,
      }).body,
    ).toContain('No fees were charged.');
  });

  it('reschedule: the new time and the clinic', () => {
    expect(rescheduledNotification(visit).body).toBe(
      'Your appointment with Dr. Ahmed Mohamed at CityCare Clinic has moved to 15 October 2025 - 3:00 PM. Please arrive 15 minutes before.',
    );
  });
});
