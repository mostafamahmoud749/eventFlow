import type { Booking, BookingTicket } from '@/types';
import { formatDate, formatPrice, formatTime } from '@/lib/format';
import { drawQrToCanvas } from '@/lib/qr';

function triggerDownload(url: string, filename: string, revoke: boolean): void {
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  if (revoke) {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + width - radius, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + radius);
  ctx.lineTo(x + width, y + height - radius);
  ctx.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
  ctx.lineTo(x + radius, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

export function downloadTicketPassPng(booking: Booking, singleTicket?: BookingTicket): void {
  const tickets = singleTicket ? [singleTicket] : booking.tickets;
  if (tickets.length === 0) return;

  const shortRef = booking.id.slice(0, 8).toUpperCase();
  const venueLabel = booking.event.venue
    ? [booking.event.venue.name, booking.event.venue.city].filter(Boolean).join(', ')
    : 'Venue TBA';

  const width = 920;
  const padding = 48;
  const headerHeight = 250;
  const ticketBlockHeight = 260;
  const ticketGap = 24;
  const footerHeight = 64;
  const height =
    padding +
    headerHeight +
    tickets.length * ticketBlockHeight +
    (tickets.length - 1) * ticketGap +
    footerHeight +
    padding;

  const scale = 2;
  const canvas = document.createElement('canvas');
  canvas.width = width * scale;
  canvas.height = height * scale;

  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.scale(scale, scale);

  // White background
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);

  // Outer subtle border
  ctx.strokeStyle = '#e2e8f0';
  ctx.lineWidth = 2;
  drawRoundedRect(ctx, 20, 20, width - 40, height - 40, 16);
  ctx.stroke();

  // Header
  const left = padding;
  let y = padding + 20;

  ctx.fillStyle = '#0f766e';
  ctx.font = '700 13px Inter, system-ui, -apple-system, sans-serif';
  ctx.fillText('EVENTFLOW · ADMISSION PASS', left, y);

  ctx.fillStyle = '#64748b';
  ctx.font = '500 13px ui-monospace, SFMono-Regular, Menlo, monospace';
  const refText = `REF #${shortRef}`;
  const refWidth = ctx.measureText(refText).width;
  ctx.fillText(refText, width - padding - refWidth, y);

  y += 42;
  ctx.fillStyle = '#0f172a';
  ctx.font = '700 28px Inter, system-ui, -apple-system, sans-serif';
  ctx.fillText(booking.event.title, left, y, width - padding * 2);

  y += 32;
  ctx.fillStyle = '#475569';
  ctx.font = '400 15px Inter, system-ui, -apple-system, sans-serif';
  ctx.fillText(
    `${formatDate(booking.event.startsAt, true)} · ${formatTime(booking.event.startsAt)} (Africa/Cairo)`,
    left,
    y,
    width - padding * 2,
  );

  y += 26;
  ctx.fillText(venueLabel, left, y, width - padding * 2);

  y += 38;
  ctx.fillStyle = '#0f172a';
  ctx.font = '600 15px Inter, system-ui, -apple-system, sans-serif';
  ctx.fillText(booking.attendeeName, left, y);
  ctx.fillStyle = '#64748b';
  ctx.font = '400 14px Inter, system-ui, -apple-system, sans-serif';
  ctx.fillText(booking.attendeeEmail, left, y + 22);

  ctx.fillStyle = '#0f172a';
  ctx.font = '600 15px Inter, system-ui, -apple-system, sans-serif';
  const totalText = formatPrice(singleTicket ? singleTicket.price : booking.totalPrice);
  const totalWidth = ctx.measureText(totalText).width;
  ctx.fillText(totalText, width - padding - totalWidth, y);

  ctx.fillStyle = '#64748b';
  ctx.font = '400 13px Inter, system-ui, -apple-system, sans-serif';
  const bookingStatusLabel = singleTicket ? singleTicket.status : booking.status;
  const statusWidth = ctx.measureText(bookingStatusLabel).width;
  ctx.fillText(bookingStatusLabel, width - padding - statusWidth, y + 22);

  // Divider
  let blockY = padding + headerHeight;
  ctx.strokeStyle = '#cbd5e1';
  ctx.setLineDash([6, 6]);
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(left, blockY - 22);
  ctx.lineTo(width - padding, blockY - 22);
  ctx.stroke();
  ctx.setLineDash([]);

  // Ticket blocks with high-contrast QR codes
  const qrSize = 200;
  for (const ticket of tickets) {
    ctx.fillStyle = '#f8fafc';
    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 1.5;
    drawRoundedRect(ctx, left, blockY, width - padding * 2, ticketBlockHeight, 12);
    ctx.fill();
    ctx.stroke();

    // QR code on the right with clean white quiet zone
    const qrX = width - padding - 24 - qrSize;
    const qrY = blockY + (ticketBlockHeight - qrSize) / 2;
    drawQrToCanvas(ctx, ticket.qrCode, qrX, qrY, qrSize, 4);

    // Ticket details on the left
    const textX = left + 28;
    const maxTextWidth = qrX - textX - 24;

    ctx.fillStyle = '#0f766e';
    ctx.font = '700 13px Inter, system-ui, -apple-system, sans-serif';
    ctx.fillText(ticket.tier.toUpperCase(), textX, blockY + 46, maxTextWidth);

    ctx.fillStyle = '#0f172a';
    ctx.font = '700 32px Inter, system-ui, -apple-system, sans-serif';
    ctx.fillText(`Seat ${ticket.seatLabel}`, textX, blockY + 90, maxTextWidth);

    ctx.fillStyle = '#475569';
    ctx.font = '500 14px Inter, system-ui, -apple-system, sans-serif';
    ctx.fillText(
      `Status: ${ticket.status}${ticket.checkedInAt ? ` · Checked in ${formatTime(ticket.checkedInAt)}` : ''}`,
      textX,
      blockY + 128,
      maxTextWidth,
    );

    ctx.fillStyle = '#64748b';
    ctx.font = '400 12px Inter, system-ui, -apple-system, sans-serif';
    ctx.fillText('Ticket code', textX, blockY + 178, maxTextWidth);

    ctx.fillStyle = '#0f172a';
    ctx.font = '500 12px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillText(ticket.qrCode, textX, blockY + 200, maxTextWidth);

    blockY += ticketBlockHeight + ticketGap;
  }

  // Footer
  ctx.fillStyle = '#64748b';
  ctx.font = '400 13px Inter, system-ui, -apple-system, sans-serif';
  ctx.fillText(
    'Present this QR code at the venue entrance. Each ticket is valid for a single scan.',
    left,
    height - padding - 12,
    width - padding * 2,
  );

  const safeSeat = singleTicket ? singleTicket.seatLabel.replace(/[^A-Za-z0-9_-]/g, '') : '';
  const filename = singleTicket
    ? `eventflow-ticket-${shortRef}-${safeSeat}.png`
    : `eventflow-tickets-${shortRef}.png`;

  if (canvas.toBlob) {
    canvas.toBlob((blob) => {
      if (blob) {
        triggerDownload(URL.createObjectURL(blob), filename, true);
      } else {
        triggerDownload(canvas.toDataURL('image/png'), filename, false);
      }
    }, 'image/png');
  } else {
    triggerDownload(canvas.toDataURL('image/png'), filename, false);
  }
}
