'use client';

import { useMemo } from 'react';
import { QrCode } from 'lucide-react';
import { encodeQrMatrix } from '@/lib/qr';

type QrCodeSvgProps = {
  value: string;
  size?: number;
  className?: string;
};

const QUIET_ZONE = 4;

export default function QrCodeSvg({ value, size = 76, className = '' }: QrCodeSvgProps) {
  const encoded = useMemo(() => {
    try {
      const matrix = encodeQrMatrix(value);
      const parts: string[] = [];

      for (let r = 0; r < matrix.size; r++) {
        for (let c = 0; c < matrix.size; c++) {
          if (matrix.modules[r][c]) {
            parts.push(`M${c + QUIET_ZONE},${r + QUIET_ZONE}h1v1h-1z`);
          }
        }
      }

      return {
        size: matrix.size,
        pathData: parts.join(''),
      };
    } catch {
      return null;
    }
  }, [value]);

  if (!encoded) {
    return (
      <div
        role="img"
        aria-label={`QR code unavailable for ticket ${value}`}
        style={{ width: size, height: size }}
        className={`flex items-center justify-center ${className}`}
      >
        <QrCode className="text-muted size-8" />
      </div>
    );
  }

  const viewBoxSize = encoded.size + QUIET_ZONE * 2;

  return (
    <svg
      role="img"
      aria-label={`QR code for ticket ${value}`}
      width={size}
      height={size}
      viewBox={`0 0 ${viewBoxSize} ${viewBoxSize}`}
      shapeRendering="crispEdges"
      className={className}
    >
      <rect width={viewBoxSize} height={viewBoxSize} fill="#ffffff" />
      <path d={encoded.pathData} fill="#0f172a" />
    </svg>
  );
}
