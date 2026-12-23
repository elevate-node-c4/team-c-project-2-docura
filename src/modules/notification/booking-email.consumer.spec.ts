import type { AppointmentDetails } from '../booking/appointments.service';
import {
  appointmentBookedEmail,
  appointmentReminderEmail,
} from './booking-email.consumer';

const appointment: AppointmentDetails = {
  id: 'appointment-1',
  status: 'confirmed',
  startsAt: new Date('2026-07-30T12:00:00Z'), // 3 PM in Cairo in the summer
  doctor: {
    id: 'doctor-1',
    name: 'Ahmed <b>Mohamed</b>',
    photoUrl: null,
    specialty: 'Cardiology',
  },
  clinic: { id: 'clinic-1', name: 'Maadi Clinic' },
  patient: { name: 'Sara', email: 'sara@example.com' },
};

it('the confirmation shows the doctor, the clinic, the time and when to arrive', async () => {
  const mail = await appointmentBookedEmail(appointment);
  expect(mail.to).toBe('sara@example.com');
  expect(mail.subject).toBe('Your DOCURA appointment is booked');
  for (const text of [mail.html, mail.text]) {
    expect(text).toContain('Hi Sara,');
    expect(text).toContain('Thursday, July 30 at 3:00 PM');
    expect(text).toContain('Cardiology');
    expect(text).toContain('Maadi Clinic');
    expect(text).toContain('Please arrive 15 minutes before the appointment.');
    expect(text).not.toMatch(/{{|}}/);
  }
  // A name can't add its own HTML to the email.
  expect(mail.html).toContain('Dr. Ahmed &lt;b&gt;Mohamed&lt;/b&gt;');
});

it('the reminder has its own subject and words', async () => {
  const mail = await appointmentReminderEmail(appointment);
  expect(mail.subject).toBe('Reminder: your DOCURA appointment');
  expect(mail.html).toContain('Your appointment is coming up');
  expect(mail.text).toContain('This is a reminder');
});
