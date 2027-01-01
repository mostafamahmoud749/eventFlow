'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Ban,
  Camera,
  CameraOff,
  CheckCircle2,
  Clock3,
  Info,
  QrCode,
  RefreshCw,
  Ticket,
  Upload,
} from 'lucide-react';
import type {
  CheckInTicketResponse,
  EventCheckInStats,
  OrganizerEventDetail,
} from '@/types';
import {
  checkInTicketApi,
  getCheckInStatsApi,
  parseCheckInError,
  type CheckInErrorInfo,
} from '@/lib/api/tickets';
import { parseApiError } from '@/lib/api/auth';
import { decodeQrFromImageData } from '@/lib/qr-decode';
import Button from '@/components/common/Button';
import { formatTime } from '@/lib/format';

type BarcodeResult = {
  rawValue?: string;
};

type BarcodeDetectorInstance = {
  detect(source: HTMLVideoElement | ImageBitmap): Promise<BarcodeResult[]>;
};

type BarcodeDetectorConstructor = new (options?: {
  formats?: string[];
}) => BarcodeDetectorInstance;

type WindowWithBarcodeDetector = Window & {
  BarcodeDetector?: BarcodeDetectorConstructor;
};

type EventCheckInProps = {
  event: OrganizerEventDetail;
};

const SCAN_COOLDOWN_MS = 2500;
const SCAN_INTERVAL_MS = 150;

function createIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `checkin-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function getBarcodeDetector(): BarcodeDetectorConstructor | null {
  if (typeof window === 'undefined') return null;
  const ctor = (window as WindowWithBarcodeDetector).BarcodeDetector;
  return typeof ctor === 'function' ? ctor : null;
}

export default function EventCheckIn({ event }: EventCheckInProps) {
  const [stats, setStats] = useState<EventCheckInStats | null>(null);
  const [loadingStats, setLoadingStats] = useState(event.status === 'PUBLISHED');
  const [statsError, setStatsError] = useState<string | null>(null);

  const [qrInput, setQrInput] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [lastSuccess, setLastSuccess] = useState<CheckInTicketResponse | null>(null);
  const [lastError, setLastError] = useState<CheckInErrorInfo | null>(null);
  const [recentCheckIns, setRecentCheckIns] = useState<CheckInTicketResponse[]>([]);

  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [decodingImage, setDecodingImage] = useState(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const scanTimerRef = useRef<number | null>(null);
  const lastScannedRef = useRef<{ value: string; at: number } | null>(null);
  const pendingKeyRef = useRef<{ qrCode: string; key: string } | null>(null);
  const submittingRef = useRef(false);

  const loadStats = useCallback(async () => {
    if (event.status !== 'PUBLISHED') return;
    setLoadingStats(true);
    setStatsError(null);

    try {
      const data = await getCheckInStatsApi(event.id);
      setStats(data);
    } catch (err: unknown) {
      setStatsError(parseApiError(err).message);
    } finally {
      setLoadingStats(false);
    }
  }, [event.id, event.status]);

  useEffect(() => {
    if (event.status !== 'PUBLISHED') return;
    void loadStats();
  }, [event.status, loadStats]);

  const stopCamera = useCallback(() => {
    if (scanTimerRef.current !== null) {
      window.clearTimeout(scanTimerRef.current);
      scanTimerRef.current = null;
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraActive(false);
  }, []);

  useEffect(() => {
    return () => {
      stopCamera();
    };
  }, [stopCamera]);

  const submitCheckIn = useCallback(
    async (rawQrCode: string) => {
      const qrCode = rawQrCode.trim();
      if (!qrCode || submittingRef.current) return;

      submittingRef.current = true;
      setSubmitting(true);
      setLastSuccess(null);
      setLastError(null);

      const idempotencyKey =
        pendingKeyRef.current && pendingKeyRef.current.qrCode === qrCode
          ? pendingKeyRef.current.key
          : createIdempotencyKey();
      pendingKeyRef.current = { qrCode, key: idempotencyKey };

      try {
        const result = await checkInTicketApi(event.id, { qrCode }, idempotencyKey);
        pendingKeyRef.current = null;
        setQrInput('');
        setLastSuccess(result);
        setRecentCheckIns((prev) => [
          result,
          ...prev.filter((item) => item.ticketId !== result.ticketId),
        ]);
        void loadStats();
      } catch (err: unknown) {
        const parsed = parseCheckInError(err);
        if (parsed.statusCode && parsed.statusCode >= 400 && parsed.statusCode < 500) {
          pendingKeyRef.current = null;
        }
        setLastError(parsed);
      } finally {
        submittingRef.current = false;
        setSubmitting(false);
      }
    },
    [event.id, loadStats],
  );

  async function handleFormSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    await submitCheckIn(qrInput);
  }

  useEffect(() => {
    if (!cameraActive || !streamRef.current) return;

    const video = videoRef.current;
    if (!video) return;

    let cancelled = false;
    video.srcObject = streamRef.current;
    void video.play().catch(() => {});

    const Detector = getBarcodeDetector();
    const detector = Detector ? new Detector({ formats: ['qr_code'] }) : null;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    const scanTick = async () => {
      if (cancelled || !streamRef.current) return;

      if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0 && !submittingRef.current) {
        let value: string | null = null;

        if (detector) {
          try {
            const barcodes = await detector.detect(video);
            value = barcodes[0]?.rawValue?.trim() ?? null;
          } catch {
            // Fall through to pure-TS decoder on transient detector errors.
          }
        }

        if (!value && ctx) {
          const maxDim = 960;
          const scale = Math.min(1, maxDim / Math.max(video.videoWidth, video.videoHeight));
          const w = Math.max(1, Math.round(video.videoWidth * scale));
          const h = Math.max(1, Math.round(video.videoHeight * scale));
          if (canvas.width !== w || canvas.height !== h) {
            canvas.width = w;
            canvas.height = h;
          }
          ctx.drawImage(video, 0, 0, w, h);
          value = decodeQrFromImageData(ctx.getImageData(0, 0, w, h));
        }

        if (value) {
          const now = Date.now();
          const prev = lastScannedRef.current;
          const inCooldown = prev && prev.value === value && now - prev.at < SCAN_COOLDOWN_MS;
          if (!inCooldown) {
            lastScannedRef.current = { value, at: now };
            setQrInput(value);
            void submitCheckIn(value);
          }
        }
      }

      if (!cancelled && streamRef.current) {
        scanTimerRef.current = window.setTimeout(() => {
          void scanTick();
        }, SCAN_INTERVAL_MS);
      }
    };

    scanTimerRef.current = window.setTimeout(() => {
      void scanTick();
    }, SCAN_INTERVAL_MS);

    return () => {
      cancelled = true;
      if (scanTimerRef.current !== null) {
        window.clearTimeout(scanTimerRef.current);
        scanTimerRef.current = null;
      }
    };
  }, [cameraActive, submitCheckIn]);

  async function startCamera() {
    setCameraError(null);

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setCameraError(
        'Camera access is unavailable in this browser. Paste the ticket code or upload a QR pass image instead.',
      );
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment' },
      });
      streamRef.current = stream;
      setCameraActive(true);
    } catch {
      stopCamera();
      setCameraError(
        'Could not access the camera. Check browser permissions or use the ticket code input below.',
      );
    }
  }

  async function handleImageUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setCameraError(null);
    setLastError(null);

    setDecodingImage(true);
    let bitmap: ImageBitmap | null = null;
    try {
      bitmap = await createImageBitmap(file);
      let value: string | null = null;
      let multipleFound = false;

      const Detector = getBarcodeDetector();
      if (Detector) {
        try {
          const detector = new Detector({ formats: ['qr_code'] });
          const barcodes = await detector.detect(bitmap);
          multipleFound = barcodes.length > 1;
          value = barcodes[0]?.rawValue?.trim() ?? null;
        } catch {
          // Fall through to pure-TS decoder.
        }
      }

      if (!value) {
        const canvas = document.createElement('canvas');
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (ctx) {
          ctx.drawImage(bitmap, 0, 0);
          value = decodeQrFromImageData(ctx.getImageData(0, 0, bitmap.width, bitmap.height));
        }
      }

      if (!value) {
        setLastError({ message: 'No QR code was found in the selected image.' });
        return;
      }

      if (multipleFound) {
        setCameraError(
          'Multiple QR codes found in this image. Checking in the first ticket — download the individual seat PNG to scan another.',
        );
      }

      setQrInput(value);
      await submitCheckIn(value);
    } catch {
      setLastError({ message: 'Could not read QR code from the selected image.' });
    } finally {
      bitmap?.close();
      setDecodingImage(false);
    }
  }

  if (event.status !== 'PUBLISHED') {
    return (
      <div className="border-line rounded-xl border bg-white p-8 text-center">
        <Info className="text-brand mx-auto mb-3 size-7" />
        <h2 className="text-xl">
          {event.status === 'DRAFT'
            ? 'Check-in opens after publishing'
            : 'Check-in unavailable for cancelled events'}
        </h2>
        <p className="text-muted mx-auto mt-2 max-w-md text-sm leading-6">
          {event.status === 'DRAFT'
            ? 'Publish this event first so attendees can book tickets and receive scannable QR codes.'
            : 'This event has been cancelled, so ticket check-in is closed.'}
        </p>
      </div>
    );
  }

  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {[
          { label: 'Total issued', value: stats?.totalIssued ?? '—', icon: Ticket },
          { label: 'Checked in', value: stats?.checkedIn ?? '—', icon: CheckCircle2 },
          { label: 'Remaining', value: stats?.remaining ?? '—', icon: Clock3 },
          { label: 'Cancelled', value: stats?.cancelled ?? '—', icon: Ban },
        ].map(({ label, value, icon: Icon }) => (
          <div key={label} className="border-line rounded-xl border bg-white p-5">
            <Icon className="text-brand mb-3 size-5" />
            <p className="text-muted text-xs">{label}</p>
            <p className="mt-2 text-2xl font-bold">{loadingStats && !stats ? '…' : value}</p>
          </div>
        ))}
      </div>

      {statsError && (
        <div
          role="alert"
          className="border-danger/30 bg-danger/5 text-danger mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border p-4 text-sm"
        >
          <span className="flex items-center gap-2">
            <AlertCircle className="size-4 shrink-0" />
            {statsError}
          </span>
          <Button variant="secondary" onClick={() => void loadStats()}>
            <RefreshCw className="size-4" />
            Retry
          </Button>
        </div>
      )}

      <div className="border-line mt-6 rounded-xl border bg-white p-6">
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-xl">Ticket check-in</h2>
            <p className="text-muted mt-1 text-sm">
              Scan an attendee’s QR code or enter the ticket code to mark it used.
            </p>
          </div>
          <Button
            variant="secondary"
            onClick={() => void loadStats()}
            disabled={loadingStats}
          >
            <RefreshCw className="size-4" />
            Refresh stats
          </Button>
        </div>

        <form onSubmit={handleFormSubmit} className="flex flex-col gap-3 sm:flex-row">
          <label className="border-line not-focus-within:hover:border-brand/60 focus-within:border-brand focus-within:ring-brand/15 flex flex-1 items-center gap-2 rounded-lg border bg-white px-3 transition-colors focus-within:ring-2">
            <QrCode className="text-muted size-4 shrink-0" />
            <input
              aria-label="Ticket QR code"
              value={qrInput}
              onChange={(e) => {
                setQrInput(e.target.value);
                pendingKeyRef.current = null;
              }}
              placeholder="Paste or scan ticket QR code (ef1...)"
              className="min-h-11 w-full bg-transparent font-mono text-sm outline-none focus-visible:outline-none"
            />
          </label>
          <Button type="submit" disabled={submitting || !qrInput.trim()}>
            {submitting ? 'Checking in…' : 'Check in ticket'}
          </Button>
        </form>

        <div className="mt-4 flex flex-wrap gap-3">
          {cameraActive ? (
            <Button type="button" variant="secondary" onClick={stopCamera}>
              <CameraOff className="size-4" />
              Stop camera
            </Button>
          ) : (
            <Button type="button" variant="secondary" onClick={() => void startCamera()}>
              <Camera className="size-4" />
              Scan with camera
            </Button>
          )}
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            className="sr-only"
            onChange={(e) => void handleImageUpload(e)}
          />
          <Button
            type="button"
            variant="secondary"
            disabled={decodingImage || submitting}
            onClick={() => fileInputRef.current?.click()}
          >
            <Upload className="size-4" />
            {decodingImage ? 'Reading image…' : 'Upload QR image'}
          </Button>
        </div>

        {cameraError && (
          <p
            role="alert"
            className="border-danger/30 bg-danger/5 text-danger mt-4 flex items-center gap-2 rounded-lg border p-4 text-sm"
          >
            <AlertCircle className="size-5 shrink-0" />
            {cameraError}
          </p>
        )}

        {cameraActive && (
          <div className="border-line mt-4 overflow-hidden rounded-lg border bg-black">
            <video
              ref={videoRef}
              muted
              playsInline
              className="mx-auto max-h-80 w-full object-contain"
            />
          </div>
        )}

        {lastSuccess && (
          <div
            role="status"
            className="bg-mint text-brand mt-5 flex items-start gap-3 rounded-lg p-4 text-sm"
          >
            <CheckCircle2 className="mt-0.5 size-5 shrink-0" />
            <div>
              <p className="font-semibold">
                Checked in · {lastSuccess.tier} · Seat {lastSuccess.seatLabel}
              </p>
              <p className="mt-0.5 text-xs">
                {lastSuccess.attendeeName} ({lastSuccess.attendeeEmail}) ·{' '}
                {formatTime(lastSuccess.checkedInAt)}
              </p>
            </div>
          </div>
        )}

        {lastError && (
          <div
            role="alert"
            className="border-danger/30 bg-danger/5 text-danger mt-5 flex items-start gap-3 rounded-lg border p-4 text-sm"
          >
            <AlertCircle className="mt-0.5 size-5 shrink-0" />
            <div>
              <p className="font-semibold">{lastError.message}</p>
              {(lastError.seatLabel || lastError.attendeeName || lastError.checkedInAt) && (
                <p className="mt-0.5 text-xs">
                  {[
                    lastError.seatLabel ? `Seat ${lastError.seatLabel}` : null,
                    lastError.attendeeName ?? null,
                    lastError.checkedInAt
                      ? `Checked in at ${formatTime(lastError.checkedInAt)}`
                      : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              )}
            </div>
          </div>
        )}
      </div>

      {recentCheckIns.length > 0 && (
        <div className="border-line mt-6 rounded-xl border bg-white p-6">
          <h2 className="mb-5 text-xl">Recent check-ins</h2>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-line text-muted border-b text-xs">
                <tr>
                  <th className="pb-3 font-medium">Seat</th>
                  <th className="pb-3 font-medium">Tier</th>
                  <th className="pb-3 font-medium">Attendee</th>
                  <th className="pb-3 text-right font-medium">Time</th>
                </tr>
              </thead>
              <tbody>
                {recentCheckIns.map((item) => (
                  <tr key={item.ticketId} className="border-line border-b last:border-0">
                    <td className="py-4 font-medium">{item.seatLabel}</td>
                    <td>{item.tier}</td>
                    <td>{item.attendeeName}</td>
                    <td className="text-right">{formatTime(item.checkedInAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </>
  );
}
