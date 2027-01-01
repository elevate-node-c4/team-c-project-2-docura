import { ConfigService } from '@nestjs/config';
import type { EventBus } from '../../common/events/event-bus';
import type { RedisClient } from '../../redis/redis.module';
import { AssistantProvider, CapacityError } from './assistant-provider';

const routing = {
  intent: 'guidance',
  specialty: 'Orthopedics',
  doctor: null,
  minor: false,
};
function setup(count = 1) {
  const multi = {
    incr: jest.fn().mockReturnThis(),
    expire: jest.fn().mockReturnThis(),
    exec: jest.fn().mockResolvedValue([count, 1]),
  };
  const provider = new AssistantProvider(
    new ConfigService({ OPENAI_API_KEY: 'fake', AI_MONTHLY_CALL_LIMIT: '10' }),
    { multi: () => multi } as unknown as RedisClient,
    { publish: jest.fn() } as unknown as EventBus,
  );
  const fetchMock = jest
    .spyOn(global, 'fetch')
    .mockRejectedValue(new Error('timeout'));
  return { provider, fetchMock };
}
afterEach(() => {
  jest.restoreAllMocks();
});
it('accepts only a validated routing decision', async () => {
  const { provider, fetchMock } = setup();
  const answer = (data: object) =>
    Response.json({
      choices: [{ message: { content: JSON.stringify(data) } }],
    });
  fetchMock
    .mockResolvedValueOnce(answer(routing))
    .mockResolvedValueOnce(answer({ ...routing, advice: 'made up' }));
  await expect(provider.classify(['pain'], ['Orthopedics'])).resolves.toEqual(
    routing,
  );
  await expect(provider.classify(['pain'], [])).rejects.toThrow();
});
it('rejects timeouts and rate limits', async () => {
  const { provider, fetchMock } = setup();
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 429 }));
  await expect(provider.classify(['question'], [])).rejects.toThrow();
  await expect(provider.classify(['question'], [])).rejects.toThrow();
});
it('blocks over-budget calls before contacting the provider', async () => {
  const { provider, fetchMock } = setup(11);
  await expect(provider.classify(['question'], [])).rejects.toThrow(
    CapacityError,
  );
  expect(fetchMock).not.toHaveBeenCalled();
});
