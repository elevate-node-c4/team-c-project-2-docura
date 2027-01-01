import {
  decodeCursor,
  encodeCursor,
  groupOf,
  NEWEST_WINDOW_HOURS,
  newestBoundary,
} from './notification-inbox';

const HOUR = 60 * 60 * 1000;
const now = new Date('2026-12-20T12:00:00.000Z');
const ago = (ms: number) => new Date(now.getTime() - ms);

describe('Newest / Old (ENG-1)', () => {
  it('is 24 hours', () => expect(NEWEST_WINDOW_HOURS).toBe(24));

  it('a notification from the last 24 hours is Newest, an older one is Old', () => {
    expect(groupOf(ago(1 * HOUR), now)).toBe('newest');
    expect(groupOf(ago(24 * HOUR - 1), now)).toBe('newest');
    expect(groupOf(ago(24 * HOUR + 1), now)).toBe('old');
    expect(groupOf(ago(10 * 24 * HOUR), now)).toBe('old');
  });

  it('exactly on the line is Old, so every notification is in exactly one group', () => {
    expect(groupOf(newestBoundary(now), now)).toBe('old');
  });
});

describe('inbox cursor', () => {
  const cursor = {
    createdAt: '2026-12-20 10:15:30.123456+00',
    id: '11111111-1111-4111-8111-111111111111',
  };

  it('survives a round trip, microseconds included', () => {
    expect(decodeCursor(encodeCursor(cursor))).toEqual(cursor);
  });

  it.each([
    ['not base64 json', 'abc'],
    ['empty object', Buffer.from('{}').toString('base64url')],
    [
      'a bad time',
      Buffer.from(
        JSON.stringify({ createdAt: "x'; drop table users;--", id: cursor.id }),
      ).toString('base64url'),
    ],
    [
      'a bad id',
      Buffer.from(
        JSON.stringify({ createdAt: cursor.createdAt, id: 'nope' }),
      ).toString('base64url'),
    ],
  ])('rejects %s with INVALID_CURSOR', (_, value) => {
    expect(() => decodeCursor(value)).toThrow(
      expect.objectContaining({
        response: expect.objectContaining({ code: 'INVALID_CURSOR' }),
      }),
    );
  });
});
