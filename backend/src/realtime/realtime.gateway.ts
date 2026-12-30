import {
  ConnectedSocket,
  MessageBody,
  type OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
} from '@nestjs/websockets';
import type { Namespace, Socket } from 'socket.io';
import { eventRoomSchema } from './dto/event-room.dto.js';
import type { RoomAck } from './types/room-ack.js';
import { RealtimeService } from './realtime.service.js';

const EVENT_ROOM_PREFIX = 'event:';

@WebSocketGateway({ namespace: '/seats', maxHttpBufferSize: 16 * 1024 })
export class RealtimeGateway implements OnGatewayInit {
  constructor(private readonly realtimeService: RealtimeService) {}

  afterInit(server: Namespace): void {
    this.realtimeService.setServer(server);
  }

  @SubscribeMessage('event:join')
  async joinEvent(
    @ConnectedSocket() client: Socket,
    @MessageBody() body: unknown,
  ): Promise<RoomAck> {
    const parsed = eventRoomSchema.safeParse(body);
    if (!parsed.success) {
      return { ok: false, error: 'Invalid event ID' };
    }

    const { eventId } = parsed.data;
    const canJoin = await this.realtimeService.canJoinEvent(eventId);
    if (!canJoin) {
      return { ok: false, error: 'Event not found' };
    }

    const room = `${EVENT_ROOM_PREFIX}${eventId}`;
    for (const currentRoom of client.rooms) {
      if (currentRoom.startsWith(EVENT_ROOM_PREFIX) && currentRoom !== room) {
        await client.leave(currentRoom);
      }
    }

    await client.join(room);
    return { ok: true, eventId };
  }

  @SubscribeMessage('event:leave')
  async leaveEvent(
    @ConnectedSocket() client: Socket,
    @MessageBody() body: unknown,
  ): Promise<RoomAck> {
    const parsed = eventRoomSchema.safeParse(body);
    if (!parsed.success) {
      return { ok: false, error: 'Invalid event ID' };
    }

    const { eventId } = parsed.data;
    await client.leave(`${EVENT_ROOM_PREFIX}${eventId}`);
    return { ok: true, eventId };
  }
}
