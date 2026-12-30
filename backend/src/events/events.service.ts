import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service.js';
import type { EventQueryDto } from './dto/event-query.dto.js';
import { Prisma } from '../generated/prisma/client.js';
import z from 'zod';
import type { OrganizerEventQueryDto } from './dto/organizer-event-query.dto.js';
import type { JwtPayload } from '../auth/types/jwt-payload.js';
import { SeatsService } from '../seats/seats.service.js';
import type { CreateEventDto } from './dto/create-event.dto.js';
import { slugify } from '../common/utils/slugify.js';
import type { UpdateEventDto } from './dto/update-event.dto.js';

const EVENT_INCLUDE = {
  category: { select: { id: true, name: true, slug: true } },
  venue: { select: { id: true, name: true, area: true, city: true } },
  organizer: { select: { id: true, name: true } },
  ticketClasses: {
    select: { id: true, name: true, price: true },
    orderBy: { price: 'asc' as const },
  },
} satisfies Prisma.EventInclude;

type EventWithRelations = Prisma.EventGetPayload<{
  include: typeof EVENT_INCLUDE;
}>;

@Injectable()
export class EventsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly seatsService: SeatsService,
  ) {}

  private serializeEvent(event: EventWithRelations) {
    return {
      ...event,
      minPrice: Number(event.minPrice),
      ticketClasses: event.ticketClasses.map((tc) => ({
        ...tc,
        price: Number(tc.price),
      })),
    };
  }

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

  private async lockOwnedEvent(
    tx: Prisma.TransactionClient,
    eventId: string,
    user: JwtPayload,
  ): Promise<void> {
    const rows =
      user.role === 'ADMIN'
        ? await tx.$queryRaw<{ id: string }[]>`
            SELECT id FROM "Event" WHERE id = ${eventId} FOR UPDATE
          `
        : await tx.$queryRaw<{ id: string }[]>`
            SELECT id FROM "Event"
            WHERE id = ${eventId} AND "organizerId" = ${user.sub}
            FOR UPDATE
          `;

    if (rows.length === 0) {
      throw new NotFoundException('Event not found');
    }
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

    const events = await this.prisma.event.findMany({
      where: {
        status: 'PUBLISHED',
        ...(accessible !== undefined && { accessible }),
        startsAt:
          from || to
            ? { ...(from && { gte: from }), ...(to && { lte: to }) }
            : { gte: new Date() },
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
      include: EVENT_INCLUDE,
      orderBy: orderByMap[sort],
      take: limit,
      skip: (page - 1) * limit,
    });

    return events.map((event) => this.serializeEvent(event));
  }

  async getEvent(idOrSlug: string) {
    const isUuid = z.uuid().safeParse(idOrSlug).success;
    const event = await this.prisma.event.findUnique({
      where: {
        ...(isUuid ? { id: idOrSlug } : { slug: idOrSlug }),
        status: 'PUBLISHED',
      },
      include: EVENT_INCLUDE,
    });

    if (!event) throw new NotFoundException('Event not found');

    return this.serializeEvent(event);
  }

  async getMyEvents(user: JwtPayload, dto: OrganizerEventQueryDto) {
    const { status, search, page, limit } = dto;
    const events = await this.prisma.event.findMany({
      where: {
        ...(user.role !== 'ADMIN' && { organizerId: user.sub }),
        ...this.buildSearchFilter(search),
        status,
      },
      include: EVENT_INCLUDE,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * limit,
      take: limit,
    });

    return events.map((event) => this.serializeEvent(event));
  }

  async getMyEvent(user: JwtPayload, eventId: string) {
    const event = await this.prisma.event.findUnique({
      where: {
        id: eventId,
        ...(user.role !== 'ADMIN' && { organizerId: user.sub }),
      },
      include: EVENT_INCLUDE,
    });

    if (!event) throw new NotFoundException('Event not found');

    const seatSummary = await this.seatsService.seatSummary(eventId);

    return { ...this.serializeEvent(event), seatSummary };
  }

  async createEvent(organizerId: string, dto: CreateEventDto) {
    const {
      title,
      description,
      coverImageUrl,
      doorsAt,
      startsAt,
      endsAt,
      rows,
      columns,
      price,
      vipPrice,
      accessible,
      categoryId,
      venueId,
    } = dto;

    const baseSlug = slugify(title);
    if (!baseSlug) {
      throw new BadRequestException(
        'Event title must contain letters or numbers',
      );
    }
    const slug = `${baseSlug}-${randomBytes(6).toString('hex')}`;

    try {
      return await this.prisma.$transaction(async (tx) => {
        const event = await tx.event.create({
          data: {
            title,
            slug,
            description,
            coverImageUrl,
            doorsAt,
            startsAt,
            endsAt,
            rows,
            columns,
            minPrice: price,
            accessible,
            organizerId,
            categoryId,
            venueId,
          },
        });

        const eventId = event.id;

        const tickets = await tx.ticketClass.createManyAndReturn({
          data: [
            { name: 'Standard', price, eventId },
            { name: 'VIP', price: vipPrice, eventId },
          ],
        });

        const { id: standardClassId } = tickets.find(
          (tc) => tc.name === 'Standard',
        )!;
        const { id: vipClassId } = tickets.find((tc) => tc.name === 'VIP')!;

        await this.seatsService.generateGrid(tx, {
          eventId,
          rows,
          columns,
          vipClassId,
          standardClassId,
        });

        const saved = await tx.event.findUniqueOrThrow({
          where: { id: eventId },
          include: EVENT_INCLUDE,
        });

        return this.serializeEvent(saved);
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        if (error.code === 'P2003') {
          throw new BadRequestException('Invalid category or venue');
        }
        if (error.code === 'P2002') {
          throw new ConflictException(
            'An event with this slug already exists; please try again',
          );
        }
      }
      throw error;
    }
  }

  async updateEvent(eventId: string, user: JwtPayload, dto: UpdateEventDto) {
    const { price, vipPrice, ...eventData } = dto;

    try {
      return await this.prisma.$transaction(async (tx) => {
        await this.lockOwnedEvent(tx, eventId, user);

        const existingEvent = await tx.event.findUniqueOrThrow({
          where: { id: eventId },
          include: { ticketClasses: true },
        });

        if (existingEvent.status === 'CANCELLED')
          throw new ConflictException('Cannot update cancelled events');
        if (
          existingEvent.status === 'PUBLISHED' &&
          (eventData.rows !== undefined ||
            eventData.columns !== undefined ||
            price !== undefined ||
            vipPrice !== undefined)
        ) {
          throw new ConflictException(
            'Seating layout and ticket prices cannot be changed after publishing',
          );
        }

        const nextStartsAt = eventData.startsAt ?? existingEvent.startsAt;
        const nextDoorsAt =
          eventData.doorsAt !== undefined
            ? eventData.doorsAt
            : existingEvent.doorsAt;
        const nextEndsAt =
          eventData.endsAt !== undefined
            ? eventData.endsAt
            : existingEvent.endsAt;

        if (nextDoorsAt && nextDoorsAt > nextStartsAt) {
          throw new BadRequestException(
            'Doors open time must be on or before the event start time',
          );
        }
        if (nextEndsAt && nextEndsAt <= nextStartsAt) {
          throw new BadRequestException(
            'End time must be after the event start time',
          );
        }

        if (existingEvent.status === 'PUBLISHED') {
          const nextVenueId =
            eventData.venueId !== undefined
              ? eventData.venueId
              : existingEvent.venueId;
          const nextDescription =
            eventData.description !== undefined
              ? eventData.description
              : existingEvent.description;

          if (eventData.startsAt !== undefined && nextStartsAt <= new Date()) {
            throw new BadRequestException(
              'Event start time must be in the future',
            );
          }
          if (!nextVenueId) {
            throw new BadRequestException(
              'Venue cannot be removed from a published event',
            );
          }
          if (!nextDescription) {
            throw new BadRequestException(
              'Description cannot be removed from a published event',
            );
          }
        }

        if (price !== undefined || vipPrice !== undefined) {
          const standardTc = existingEvent.ticketClasses.find(
            (tc) => tc.name === 'Standard',
          );
          const vipTc = existingEvent.ticketClasses.find(
            (tc) => tc.name === 'VIP',
          );

          if (
            (price !== undefined && !standardTc) ||
            (vipPrice !== undefined && !vipTc)
          ) {
            throw new ConflictException(
              'Event is missing default ticket classes',
            );
          }

          const nextPrice =
            price ?? (standardTc ? Number(standardTc.price) : undefined);
          const nextVipPrice =
            vipPrice ?? (vipTc ? Number(vipTc.price) : undefined);

          if (
            nextPrice !== undefined &&
            nextVipPrice !== undefined &&
            nextVipPrice < nextPrice
          ) {
            throw new BadRequestException(
              'VIP price must be greater than or equal to Standard price',
            );
          }
        }

        if (price !== undefined) {
          await tx.ticketClass.update({
            where: { eventId_name: { eventId, name: 'Standard' } },
            data: { price },
          });
        }
        if (vipPrice !== undefined) {
          await tx.ticketClass.update({
            where: { eventId_name: { eventId, name: 'VIP' } },
            data: { price: vipPrice },
          });
        }

        if (Object.keys(eventData).length > 0 || price !== undefined) {
          await tx.event.update({
            where: { id: eventId },
            data: {
              ...eventData,
              ...(price !== undefined && { minPrice: price }),
            },
          });
        }

        const gridChanged =
          (eventData.rows !== undefined &&
            eventData.rows !== existingEvent.rows) ||
          (eventData.columns !== undefined &&
            eventData.columns !== existingEvent.columns);

        if (gridChanged) {
          const standardTc = existingEvent.ticketClasses.find(
            (tc) => tc.name === 'Standard',
          );
          const vipTc = existingEvent.ticketClasses.find(
            (tc) => tc.name === 'VIP',
          );
          if (!standardTc || !vipTc) {
            throw new ConflictException(
              'Event is missing default ticket classes',
            );
          }

          await this.seatsService.regenerateGrid(tx, {
            standardClassId: standardTc.id,
            vipClassId: vipTc.id,
            eventId,
            columns: eventData.columns ?? existingEvent.columns,
            rows: eventData.rows ?? existingEvent.rows,
          });
        }

        const saved = await tx.event.findUniqueOrThrow({
          where: { id: eventId },
          include: EVENT_INCLUDE,
        });

        return this.serializeEvent(saved);
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2003'
      ) {
        throw new BadRequestException('Invalid category or venue');
      }
      throw error;
    }
  }

  async publishEvent(eventId: string, user: JwtPayload) {
    return await this.prisma.$transaction(async (tx) => {
      await this.lockOwnedEvent(tx, eventId, user);

      const event = await tx.event.findUniqueOrThrow({
        where: { id: eventId },
      });

      if (event.status === 'PUBLISHED')
        throw new ConflictException('Event is already published');
      if (event.status === 'CANCELLED')
        throw new ConflictException('Cannot publish cancelled events');
      if (event.startsAt <= new Date()) {
        throw new BadRequestException('Event start time must be in the future');
      }
      if (!event.venueId) {
        throw new BadRequestException('Venue is required before publishing');
      }
      if (!event.description) {
        throw new BadRequestException(
          'Description is required before publishing',
        );
      }
      const published = await tx.event.update({
        where: { id: eventId },
        data: { status: 'PUBLISHED' },
        include: EVENT_INCLUDE,
      });

      return this.serializeEvent(published);
    });
  }

  async cancelEvent(eventId: string, user: JwtPayload) {
    return await this.prisma.$transaction(async (tx) => {
      await this.lockOwnedEvent(tx, eventId, user);

      const event = await tx.event.findUniqueOrThrow({
        where: { id: eventId },
      });

      if (event.status === 'CANCELLED')
        throw new ConflictException('Event is already cancelled');
      if (event.status === 'DRAFT')
        throw new ConflictException(
          'Draft events cannot be cancelled; delete them instead',
        );

      const cancelled = await tx.event.update({
        where: { id: eventId },
        data: { status: 'CANCELLED' },
        include: EVENT_INCLUDE,
      });

      return this.serializeEvent(cancelled);
    });
  }

  async deleteEvent(eventId: string, user: JwtPayload) {
    await this.prisma.$transaction(async (tx) => {
      await this.lockOwnedEvent(tx, eventId, user);

      const event = await tx.event.findUniqueOrThrow({
        where: { id: eventId },
      });

      if (event.status !== 'DRAFT')
        throw new ConflictException(
          'Only draft events can be deleted; cancel published events instead',
        );

      await tx.event.delete({
        where: { id: eventId },
      });
    });
  }
}
