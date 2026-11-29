import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import type { EventQueryDto } from './dto/event-query.dto.js';
import { Prisma } from '../generated/prisma/client.js';
import z from 'zod';
import type { OrganizerEventQueryDto } from './dto/organizer-event-query.dto.js';
import type { JwtPayload } from '../auth/types/jwt-payload.js';

@Injectable()
export class EventsService {
  constructor(private readonly prisma: PrismaService) {}

  private readonly eventInclude = {
    category: { select: { id: true, name: true, slug: true } },
    venue: { select: { id: true, name: true, area: true, city: true } },
    organizer: { select: { id: true, name: true } },
    ticketClasses: {
      select: { id: true, name: true, price: true },
      orderBy: { price: 'asc' as const },
    },
  } satisfies Prisma.EventInclude;

  private buildSearchFilter(search?: string): Prisma.EventWhereInput {
    if (!search) return {};

    return {
      OR: [
        { title: { contains: search, mode: 'insensitive' } },
        { description: { contains: search, mode: 'insensitive' } },
        { venue: { is: { name: { contains: search, mode: 'insensitive' } } } },
        { organizer: { name: { contains: search, mode: 'insensitive' } } },
      ],
    };
  }

  async getEvents(dto: EventQueryDto) {
    const {
      sort,
      page,
      limit,
      search,
      category,
      from,
      to,
      maxPrice,
      city,
      area,
      accessible,
    } = dto;

    const orderByMap: Record<
      EventQueryDto['sort'],
      Prisma.EventOrderByWithRelationInput[]
    > = {
      recommended: [{ startsAt: 'asc' }, { createdAt: 'desc' }],
      date: [{ startsAt: 'asc' }],
      'price-low': [{ minPrice: 'asc' }, { startsAt: 'asc' }],
      'price-high': [{ minPrice: 'desc' }, { startsAt: 'asc' }],
    };

    return await this.prisma.event.findMany({
      where: {
        status: 'PUBLISHED',
        ...(accessible !== undefined && { accessible }),
        ...(from || to
          ? { startsAt: { ...(from && { gte: from }), ...(to && { lte: to }) } }
          : {}),
        ...(maxPrice !== undefined && { minPrice: { lte: maxPrice } }),
        ...(category && {
          category: {
            is: {
              OR: [
                { slug: { equals: category, mode: 'insensitive' } },
                { name: { equals: category, mode: 'insensitive' } },
              ],
            },
          },
        }),
        ...((city || area) && {
          venue: {
            is: {
              ...(city && { city: { equals: city, mode: 'insensitive' } }),
              ...(area && { area: { equals: area, mode: 'insensitive' } }),
            },
          },
        }),
        ...this.buildSearchFilter(search),
      },
      include: this.eventInclude,
      orderBy: orderByMap[sort],
      take: limit,
      skip: (page - 1) * limit,
    });
  }

  async getEvent(idOrSlug: string) {
    const isUuid = z.uuid().safeParse(idOrSlug).success;
    const event = await this.prisma.event.findUnique({
      where: {
        ...(isUuid ? { id: idOrSlug } : { slug: idOrSlug }),
        status: 'PUBLISHED',
      },
      include: this.eventInclude,
    });

    if (!event) throw new NotFoundException('Event not found');

    return event;
  }

  async getMyEvents(user: JwtPayload, dto: OrganizerEventQueryDto) {
    const { status, search, page, limit } = dto;
    return this.prisma.event.findMany({
      where: {
        ...(user.role !== 'ADMIN' && { organizerId: user.sub }),
        ...this.buildSearchFilter(search),
        status,
      },
      include: this.eventInclude,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * limit,
      take: limit,
    });
  }

  async getMyEvent(user: JwtPayload, eventId: string) {
    const event = await this.prisma.event.findUnique({
      where: {
        id: eventId,
        ...(user.role !== 'ADMIN' && { organizerId: user.sub }),
      },
      include: this.eventInclude,
    });

    if (!event) throw new NotFoundException('Event not found');
    const seatCounts = await this.prisma.seat.groupBy({
      by: ['status'],
      where: { eventId: event.id },
      _count: { _all: true },
    });

    const seatSummary = { total: 0, available: 0, held: 0, booked: 0 };
    for (const row of seatCounts) {
      seatSummary.total += row._count._all;
      if (row.status === 'AVAILABLE') seatSummary.available = row._count._all;
      if (row.status === 'HELD') seatSummary.held = row._count._all;
      if (row.status === 'BOOKED') seatSummary.booked = row._count._all;
    }

    return { ...event, seatSummary };
  }
}
