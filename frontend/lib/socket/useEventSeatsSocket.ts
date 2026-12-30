'use client';

import { useEffect, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import type { Socket } from 'socket.io-client';
import { API_BASE_URL } from '@/lib/api/client';
import type { RealtimeConnectionStatus, RoomAck, SeatsUpdatedEvent } from '@/types';

type ServerToClientEvents = {
  'seats:updated': (payload: SeatsUpdatedEvent) => void;
};

type ClientToServerEvents = {
  'event:join': (payload: { eventId: string }, ack?: (response: RoomAck) => void) => void;
  'event:leave': (payload: { eventId: string }, ack?: (response: RoomAck) => void) => void;
};

type SeatsSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

export type UseEventSeatsSocketOptions = {
  eventId: string | null | undefined;
  onSeatsUpdated: (payload: SeatsUpdatedEvent) => void;
  onReconnect?: () => void;
};

export type UseEventSeatsSocketResult = {
  connectionStatus: RealtimeConnectionStatus;
};

export function useEventSeatsSocket({
  eventId,
  onSeatsUpdated,
  onReconnect,
}: UseEventSeatsSocketOptions): UseEventSeatsSocketResult {
  const [connectionStatus, setConnectionStatus] = useState<RealtimeConnectionStatus>(() =>
    eventId ? 'connecting' : 'disconnected',
  );

  const onSeatsUpdatedRef = useRef(onSeatsUpdated);
  const onReconnectRef = useRef(onReconnect);

  useEffect(() => {
    onSeatsUpdatedRef.current = onSeatsUpdated;
  }, [onSeatsUpdated]);

  useEffect(() => {
    onReconnectRef.current = onReconnect;
  }, [onReconnect]);

  useEffect(() => {
    if (!eventId) {
      setConnectionStatus('disconnected');
      return;
    }

    setConnectionStatus('connecting');

    const socket: SeatsSocket = io(`${API_BASE_URL}/seats`, {
      forceNew: true,
      reconnection: true,
    });

    let isDisposed = false;
    let hasConnectedBefore = false;
    let disconnectedAfterConnect = false;

    const handleConnect = () => {
      if (isDisposed) return;

      const isReconnect = hasConnectedBefore && disconnectedAfterConnect;
      hasConnectedBefore = true;
      disconnectedAfterConnect = false;

      socket.emit('event:join', { eventId }, (ack?: RoomAck) => {
        if (isDisposed || !socket.connected) return;
        setConnectionStatus(ack && !ack.ok ? 'disconnected' : 'connected');
        if (isReconnect) {
          onReconnectRef.current?.();
        }
      });
    };

    const handleDisconnect = () => {
      if (isDisposed) return;
      if (hasConnectedBefore) {
        disconnectedAfterConnect = true;
      }
      setConnectionStatus(socket.active ? 'reconnecting' : 'disconnected');
    };

    const handleConnectError = () => {
      if (isDisposed) return;
      setConnectionStatus(socket.active ? 'reconnecting' : 'disconnected');
    };

    const handleReconnectAttempt = () => {
      if (isDisposed) return;
      setConnectionStatus('reconnecting');
    };

    const handleReconnectFailed = () => {
      if (isDisposed) return;
      setConnectionStatus('disconnected');
    };

    const handleSeatsUpdated = (payload: SeatsUpdatedEvent) => {
      if (isDisposed || payload.eventId !== eventId) return;
      onSeatsUpdatedRef.current(payload);
    };

    socket.on('connect', handleConnect);
    socket.on('disconnect', handleDisconnect);
    socket.on('connect_error', handleConnectError);
    socket.on('seats:updated', handleSeatsUpdated);
    socket.io.on('reconnect_attempt', handleReconnectAttempt);
    socket.io.on('reconnect_failed', handleReconnectFailed);

    return () => {
      isDisposed = true;
      if (socket.connected) {
        socket.emit('event:leave', { eventId });
      }
      socket.off('connect', handleConnect);
      socket.off('disconnect', handleDisconnect);
      socket.off('connect_error', handleConnectError);
      socket.off('seats:updated', handleSeatsUpdated);
      socket.io.off('reconnect_attempt', handleReconnectAttempt);
      socket.io.off('reconnect_failed', handleReconnectFailed);
      socket.disconnect();
    };
  }, [eventId]);

  return { connectionStatus };
}
