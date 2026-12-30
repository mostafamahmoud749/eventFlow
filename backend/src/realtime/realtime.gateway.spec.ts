import { Test, type TestingModule } from '@nestjs/testing';
import type { Namespace, Socket } from 'socket.io';
import { RealtimeGateway } from './realtime.gateway.js';
import { RealtimeService } from './realtime.service.js';

const EVENT_A = '11111111-1111-4111-8111-111111111111';
const EVENT_B = '22222222-2222-4222-8222-222222222222';

function createMockSocket(initialRooms: string[] = []) {
  const rooms = new Set<string>(['socket-1', ...initialRooms]);
  const join = vi.fn((room: string) => {
    rooms.add(room);
    return Promise.resolve();
  });
  const leave = vi.fn((room: string) => {
    rooms.delete(room);
    return Promise.resolve();
  });

  return {
    socket: { id: 'socket-1', rooms, join, leave } as unknown as Socket,
    rooms,
    join,
    leave,
  };
}

describe('RealtimeGateway', () => {
  let gateway: RealtimeGateway;
  const setServer = vi.fn();
  const canJoinEvent = vi.fn<(eventId: string) => Promise<boolean>>();

  beforeEach(async () => {
    vi.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        RealtimeGateway,
        {
          provide: RealtimeService,
          useValue: { setServer, canJoinEvent },
        },
      ],
    }).compile();

    gateway = module.get(RealtimeGateway);
  });

  it('binds the Socket.IO namespace to RealtimeService on init', () => {
    const mockNamespace = {} as Namespace;
    gateway.afterInit(mockNamespace);

    expect(setServer).toHaveBeenCalledWith(mockNamespace);
  });

  describe('joinEvent', () => {
    it('rejects invalid event IDs without hitting the service', async () => {
      const { socket, join } = createMockSocket();

      await expect(
        gateway.joinEvent(socket, { eventId: 'not-a-uuid' }),
      ).resolves.toEqual({ ok: false, error: 'Invalid event ID' });

      expect(canJoinEvent).not.toHaveBeenCalled();
      expect(join).not.toHaveBeenCalled();
    });

    it('rejects events that are not joinable', async () => {
      const { socket, join } = createMockSocket();
      canJoinEvent.mockResolvedValueOnce(false);

      await expect(
        gateway.joinEvent(socket, { eventId: EVENT_A }),
      ).resolves.toEqual({ ok: false, error: 'Event not found' });

      expect(canJoinEvent).toHaveBeenCalledWith(EVENT_A);
      expect(join).not.toHaveBeenCalled();
    });

    it('normalizes UUID, leaves previous event room, and joins the target room', async () => {
      const { socket, rooms, join, leave } = createMockSocket([
        `event:${EVENT_A}`,
      ]);
      canJoinEvent.mockResolvedValueOnce(true);

      await expect(
        gateway.joinEvent(socket, { eventId: EVENT_B.toUpperCase() }),
      ).resolves.toEqual({ ok: true, eventId: EVENT_B });

      expect(canJoinEvent).toHaveBeenCalledWith(EVENT_B);
      expect(leave).toHaveBeenCalledWith(`event:${EVENT_A}`);
      expect(leave).not.toHaveBeenCalledWith('socket-1');
      expect(join).toHaveBeenCalledWith(`event:${EVENT_B}`);
      expect(rooms.has(`event:${EVENT_B}`)).toBe(true);
      expect(rooms.has(`event:${EVENT_A}`)).toBe(false);
    });
  });

  describe('leaveEvent', () => {
    it('rejects invalid event IDs', async () => {
      const { socket, leave } = createMockSocket([`event:${EVENT_A}`]);

      await expect(
        gateway.leaveEvent(socket, { eventId: 'bad' }),
      ).resolves.toEqual({ ok: false, error: 'Invalid event ID' });

      expect(leave).not.toHaveBeenCalled();
    });

    it('leaves the event room and returns ok', async () => {
      const { socket, leave } = createMockSocket([`event:${EVENT_A}`]);

      await expect(
        gateway.leaveEvent(socket, { eventId: EVENT_A.toUpperCase() }),
      ).resolves.toEqual({ ok: true, eventId: EVENT_A });

      expect(leave).toHaveBeenCalledWith(`event:${EVENT_A}`);
    });
  });
});
