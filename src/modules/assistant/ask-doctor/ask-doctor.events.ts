import type { DomainEvent } from '../../../common/events/event-bus';

export const QuestionEventNames = {
  answered: 'question.answered',
  escalated: 'question.escalated', // no answer after 20 hours: for the clinic's team
  overdue: 'question.overdue', // no answer after 24 hours: for the patient
  emergencyDetected: 'question.emergency_detected', // BR-42: for the audit log
} as const;

/** Ids only: nothing medical goes into an event. */
interface QuestionIds {
  questionId: string;
  userId: string;
}

export type QuestionAnsweredEvent = DomainEvent<
  typeof QuestionEventNames.answered,
  QuestionIds
>;
export type QuestionEscalatedEvent = DomainEvent<
  typeof QuestionEventNames.escalated,
  { questionId: string }
>;
export type QuestionOverdueEvent = DomainEvent<
  typeof QuestionEventNames.overdue,
  QuestionIds
>;
export type EmergencyDetectedEvent = DomainEvent<
  typeof QuestionEventNames.emergencyDetected,
  { questionId: string }
>;
