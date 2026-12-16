import type { DomainEvent, EventBus } from '../../../common/events/event-bus';
import type { DoctorRef, FavoritesRepository } from './favorites.repository';
import { FavoritesService } from './favorites.service';

const USER = '11111111-1111-4111-8111-111111111111';
const DOCTOR = '22222222-2222-4222-8222-222222222222';

function setup(doctor?: Partial<DoctorRef>, added: Date | null = new Date()) {
  const ref: DoctorRef | undefined = doctor && {
    id: DOCTOR,
    name: 'Sara Mahmoud',
    bookable: true,
    ...doctor,
  };
  const repo = {
    findDoctor: jest.fn().mockResolvedValue(ref),
    add: jest.fn().mockResolvedValue(added),
    remove: jest.fn().mockResolvedValue(undefined),
    favoritedAmong: jest.fn().mockResolvedValue(new Set([DOCTOR])),
  };
  const published: DomainEvent[] = [];
  const events = { publish: (e: DomainEvent) => published.push(e) };
  const service = new FavoritesService(
    repo as unknown as FavoritesRepository,
    events as unknown as EventBus,
  );
  return { service, repo, published };
}

const codeOf = (run: Promise<unknown>) =>
  run.then(
    () => undefined,
    (e: { response: { code: string } }) => e.response.code,
  );

describe('FavoritesService (CAT-5)', () => {
  it('saves the favorite and publishes doctor.favorited once', async () => {
    const { service, published } = setup({});
    const res = await service.favorite(USER, DOCTOR);
    expect(res.data).toEqual({ doctorId: DOCTOR, favorited: true });
    expect(published).toHaveLength(1);
    expect(published[0]).toMatchObject({
      name: 'doctor.favorited',
      payload: { userId: USER, doctorId: DOCTOR, doctorName: 'Sara Mahmoud' },
    });
  });

  it('favoriting an already-favorited doctor succeeds without a second event', async () => {
    const { service, published } = setup({}, null);
    const res = await service.favorite(USER, DOCTOR);
    expect(res.data.favorited).toBe(true);
    expect(published).toHaveLength(0);
  });

  it.each([
    ['unknown', undefined],
    ['unverified or deactivated', { bookable: false }],
  ])('treats a %s doctor as not found', async (_, doctor) => {
    const { service, repo, published } = setup(doctor);
    expect(await codeOf(service.favorite(USER, DOCTOR))).toBe('DOCTOR_NOT_FOUND');
    expect(repo.add).not.toHaveBeenCalled();
    expect(published).toHaveLength(0);
  });

  it('unfavoriting succeeds even if it was not a favorite or the doctor is now inactive', async () => {
    const { service, repo } = setup({ bookable: false });
    const res = await service.unfavorite(USER, DOCTOR);
    expect(res.data).toEqual({ doctorId: DOCTOR, favorited: false });
    expect(repo.remove).toHaveBeenCalledWith(USER, DOCTOR);
  });

  it('unfavoriting an unknown doctor is a 404', async () => {
    const { service } = setup(undefined);
    expect(await codeOf(service.unfavorite(USER, DOCTOR))).toBe('DOCTOR_NOT_FOUND');
  });

  it('gives guests no favorite state and skips the query for an empty list', async () => {
    const { service, repo } = setup({});
    expect((await service.favoritedDoctorIds(undefined, [DOCTOR])).size).toBe(0);
    expect((await service.favoritedDoctorIds(USER, [])).size).toBe(0);
    expect(repo.favoritedAmong).not.toHaveBeenCalled();
    expect(await service.favoritedDoctorIds(USER, [DOCTOR])).toEqual(new Set([DOCTOR]));
  });
});