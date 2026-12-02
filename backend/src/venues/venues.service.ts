import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import type { VenueQueryDto } from './dto/venue-query.dto.js';
import type { CreateVenueDto } from './dto/create-venue.dto.js';
import type { UpdateVenueDto } from './dto/update-venue.dto.js';
import { Prisma } from '../generated/prisma/client.js';

@Injectable()
export class VenuesService {
  constructor(private readonly prisma: PrismaService) {}

  async getVenues(dto: VenueQueryDto) {
    const { page, city, area, search } = dto;
    const limit = 20;

    return await this.prisma.venue.findMany({
      where: {
        ...(city && { city: { equals: city, mode: 'insensitive' } }),
        ...(area && { area: { equals: area, mode: 'insensitive' } }),
        ...(search && {
          OR: [
            { name: { contains: search, mode: 'insensitive' } },
            { area: { contains: search, mode: 'insensitive' } },
            { street: { contains: search, mode: 'insensitive' } },
          ],
        }),
      },
      orderBy: { name: 'asc' },
      take: limit,
      skip: (page - 1) * limit,
    });
  }

  async getVenue(id: string) {
    const venue = await this.prisma.venue.findUnique({ where: { id } });
    if (!venue) {
      throw new NotFoundException('Venue not found');
    }
    return venue;
  }

  async createVenue(dto: CreateVenueDto) {
    return this.prisma.venue.create({ data: dto });
  }

  async updateVenue(id: string, dto: UpdateVenueDto) {
    try {
      return await this.prisma.venue.update({
        where: { id },
        data: dto,
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2025'
      ) {
        throw new NotFoundException('Venue not found');
      }
      Logger.warn(error);
      throw error;
    }
  }

  async deleteVenue(id: string) {
    try {
      await this.prisma.venue.delete({ where: { id } });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        if (error.code === 'P2025')
          throw new NotFoundException('Venue not found');
        if (error.code === 'P2003')
          throw new ConflictException(
            'Venue is used by events and cannot be deleted',
          );
      }
      throw error;
    }
  }
}
