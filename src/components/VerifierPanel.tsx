import { ChangeEvent, ClipboardEvent, DragEvent, FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CalendarClock,
  CheckCircle2,
  ClipboardPaste,
  Clock,
  ExternalLink,
  Eye,
  ImagePlus,
  MessageCircle,
  Play,
  Search,
  ShieldCheck,
  Square,
  Trash2,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import {
  ListingVerificationRecord,
  PropertyListing,
  VERIFICATION_PROOF_KIND_LABELS,
  VERIFICATION_STATUS_LABELS,
  VerificationProofImage,
  VerificationProofKind,
  VerificationStatus,
  VerifierSession,
} from '../types';
import {
  compressScreenshotFile,
  extractPortalRefFromUrl,
  formatDurationMs,
  formatExactTimestampEs,
  getSessionDurationMs,
  inferPortalName,
  maskPhoneForBadge,
} from '../lib/verifications';
import {
  formatRastreaReference,
  getOwnerDisplayName,
  normalizeSafeListingUrl,
} from '../lib/listingFilters';

type VerifierTab = 'listado' | 'verificadas' | 'jornadas';

interface VerifierPanelProps {
  currentUserUid: string;
  currentUserName: string;
  currentUserEmail: string;
  listings: PropertyListing[];
  verifications: Record<string, ListingVerificationRecord>;
  sessions: VerifierSession[];
  adClickTimestamps: Record<string, string>;
  localProofsByListing: Record<string, VerificationProofImage[]>;
  isAdmin: boolean;
  onBackToSearch: () => void;
  onStartSession: () => VerifierSession;
  onEndSession: (sessionId: string, notes?: string) => void;
  onRecordAdClick: (listing: PropertyListing) => string; // returns clickedAt ISO
  onSaveVerification: (
    record: ListingVerificationRecord,
    newProofs: VerificationProofImage[]
  ) => Promise<void>;
  onDeleteProof: (listingId: string, proofId: string) => void;
  onOpenProofModal: (verification: ListingVerificationRecord, listingTitle?: string) => void;
}

export function VerifierPanel({
  currentUserUid,
  currentUserName,
  currentUserEmail,
  listings,
  verifications,
  sessions,
  adClickTimestamps,
  localProofsByListing,
  isAdmin,
  onBackToSearch,
  onStartSession,
  onEndSession,
  onRecordAdClick,
  onSaveVerification,
  onDeleteProof,
  onOpenProofModal,
}: VerifierPanelProps) {
  const [tab, setTab] = useState<VerifierTab>('listado');
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'pendiente' | VerificationStatus>('all');
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [visibleCount, setVisibleCount] = useState(40);
  const [endNotes, setEndNotes] = useState('');
  const [showEndModal, setShowEndModal] = useState(false);

  // Modal state for registering/editing a verification
  const [editingListing, setEditingListing] = useState<PropertyListing | null>(null);
  const [formStatus, setFormStatus] = useState<VerificationStatus>('publicado');
  const [formPortalRef, setFormPortalRef] = useState('');
  const [formCheckedUrl, setFormCheckedUrl] = useState('');
  const [formPhoneConfirmed, setFormPhoneConfirmed] = useState(true);
  const [formSeenPhone, setFormSeenPhone] = useState('');
  const [formNameConfirmed, setFormNameConfirmed] = useState(true);
  const [formSeenName, setFormSeenName] = useState('');
  const [formHasUrlVisible, setFormHasUrlVisible] = useState(false);
  const [formHasDateTimeVisible, setFormHasDateTimeVisible] = useState(false);
  const [formHasContactVisible, setFormHasContactVisible] = useState(false);
  const [formWhatsappChecked, setFormWhatsappChecked] = useState(false);
  const [formConfirmedParticular, setFormConfirmedParticular] = useState(false);
  const [formVisitsAllowed, setFormVisitsAllowed] = useState(false);
  const [formNotes, setFormNotes] = useState('');
  const [formClickedAt, setFormClickedAt] = useState('');
  const [formProofs, setFormProofs] = useState<VerificationProofImage[]>([]);
  const [formError, setFormError] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const activeSession = useMemo(
    () =>
      sessions.find(
        (s) => s.verifierUid === currentUserUid && s.status === 'activa'
      ) || null,
    [sessions, currentUserUid]
  );

  const visibleSessions = useMemo(
    () =>
      (isAdmin
        ? sessions
        : sessions.filter((s) => s.verifierUid === currentUserUid)
      )
        .slice()
        .sort((a, b) => b.startedAt.localeCompare(a.startedAt)),
    [sessions, isAdmin, currentUserUid]
  );

  // Live timer tick only while a work session is active
  useEffect(() => {
    if (!activeSession) return;
    const id = window.setInterval(() => setNowTick(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [activeSession]);

  const elapsedFormatted = useMemo(() => {
    if (!activeSession) return '00:00:00';
    const start = new Date(activeSession.startedAt).getTime();
    if (Number.isNaN(start)) return '00:00:00';
    const totalSec = Math.max(0, Math.floor((nowTick - start) / 1000));
    const h = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    return [h, m, s].map((v) => String(v).padStart(2, '0')).join(':');
  }, [activeSession, nowTick]);

  const summary = useMemo(() => {
    const allV = Object.values(verifications);
    const mine = isAdmin ? allV : allV.filter((v) => v.verifierUid === currentUserUid);
    return {
      total: mine.length,
      published: mine.filter((v) => v.status === 'publicado').length,
      unavailable: mine.filter((v) => v.status === 'no_disponible').length,
      noContact: mine.filter((v) => v.status === 'sin_contacto').length,
      proofs: mine.reduce((acc, v) => acc + (v.proofCount || 0), 0),
    };
  }, [verifications, isAdmin, currentUserUid]);

  const filteredListings = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return listings.filter((listing) => {
      const ver = verifications[listing.id];
      if (statusFilter === 'pendiente' && ver) return false;
      if (
        statusFilter !== 'all' &&
        statusFilter !== 'pendiente' &&
        ver?.status !== statusFilter
      ) {
        return false;
      }
      if (q) {
        const ref = formatRastreaReference(listing).toLowerCase();
        const hay = `${ref} ${listing.reference} ${listing.city} ${listing.neighborhood} ${listing.street} ${listing.phoneFull} ${listing.advertiserName} ${listing.portal || ''} ${ver?.portalRef || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [listings, verifications, searchQuery, statusFilter]);

  const verifiedList = useMemo(() => {
    const allV = Object.values(verifications);
    const mine = isAdmin ? allV : allV.filter((v) => v.verifierUid === currentUserUid);
    return mine.sort((a, b) => b.verifiedAt.localeCompare(a.verifiedAt));
  }, [verifications, isAdmin, currentUserUid]);

  const openVerificationModal = (listing: PropertyListing, forcedClickedAt?: string) => {
    const existing = verifications[listing.id];
    const existingProofs = localProofsByListing[listing.id] || [];
    const safeUrl = normalizeSafeListingUrl(listing.listingUrl);
    const ownerName = getOwnerDisplayName(listing.advertiserName);
    const cleanPhone = (listing.phoneFull || '').replace(/^(?:\+34|0034)\s*/, '').trim();

    setEditingListing(listing);
    setFormError('');
    setFormStatus(existing?.status || 'publicado');
    setFormPortalRef(
      existing?.portalRef ||
        extractPortalRefFromUrl(listing.listingUrl, listing.reference)
    );
    setFormCheckedUrl(existing?.checkedUrl || safeUrl || listing.listingUrl || '');
    setFormPhoneConfirmed(existing ? existing.phoneConfirmed : Boolean(cleanPhone));
    setFormSeenPhone(cleanPhone);
    setFormNameConfirmed(existing ? existing.advertiserNameConfirmed : Boolean(ownerName));
    setFormSeenName(existing?.seenAdvertiserName || ownerName || '');
    setFormHasUrlVisible(existing?.hasUrlVisible || false);
    setFormHasDateTimeVisible(existing?.hasDateTimeVisible || false);
    setFormHasContactVisible(existing?.hasContactVisible || false);
    setFormWhatsappChecked(existing?.whatsappChecked || false);
    setFormConfirmedParticular(existing?.confirmedParticular || false);
    setFormVisitsAllowed(existing?.visitsAllowed || false);
    setFormNotes(existing?.notes || '');
    setFormClickedAt(
      forcedClickedAt ||
        adClickTimestamps[listing.id] ||
        existing?.clickedAdAt ||
        new Date().toISOString()
    );
    setFormProofs(existingProofs);
  };

  const handleOpenAdClick = (listing: PropertyListing) => {
    const clickedAt = onRecordAdClick(listing);
    const safeUrl = normalizeSafeListingUrl(listing.listingUrl);
    if (safeUrl) {
      window.open(safeUrl, '_blank', 'noopener,noreferrer');
    }
    // Automatically prepare verification form with exact click timestamp
    openVerificationModal(listing, clickedAt);
  };

  const processFiles = async (files: FileList | File[]) => {
    if (!editingListing) return;
    const list = Array.from(files).filter((f) => f.type.startsWith('image/'));
    if (list.length === 0) {
      setFormError('No se detectó ninguna imagen válida.');
      return;
    }
    setFormError('');
    setIsUploading(true);
    try {
      const added: VerificationProofImage[] = [];
      for (const file of list.slice(0, 6)) {
        const compressed = await compressScreenshotFile(file);
        added.push({
          id: `vp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          listingId: editingListing.id,
          verificationId: editingListing.id,
          verifierUid: currentUserUid,
          kind: formProofs.length === 0 && added.length === 0 ? 'completa' : 'contacto_y_telefono',
          caption: '',
          dataUrl: compressed.dataUrl,
          seenPhone: formSeenPhone.trim(),
          width: compressed.width,
          height: compressed.height,
          sizeBytes: compressed.sizeBytes,
          uploadedAt: new Date().toISOString(),
        });
      }
      setFormProofs((prev) => [...prev, ...added].slice(0, 8));
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : 'No se pudo procesar la imagen.'
      );
    } finally {
      setIsUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) void processFiles(e.target.files);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer?.files) void processFiles(e.dataTransfer.files);
  };

  const handlePaste = (e: ClipboardEvent<HTMLDivElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const files: File[] = [];
    for (let i = 0; i < items.length; i += 1) {
      if (items[i].type.startsWith('image/')) {
        const f = items[i].getAsFile();
        if (f) files.push(f);
      }
    }
    if (files.length > 0) {
      e.preventDefault();
      void processFiles(files);
    }
  };

  const handleSaveForm = async (e: FormEvent) => {
    e.preventDefault();
    if (!editingListing) return;
    setFormError('');

    if (formStatus === 'publicado' && formProofs.length === 0) {
      setFormError(
        'Adjunta al menos 1 pantallazo de prueba donde se vea la URL arriba, fecha/hora del ordenador abajo y los datos de contacto.'
      );
      return;
    }

    const active = activeSession || onStartSession();
    const nowIso = new Date().toISOString();
    const cleanPhone = formPhoneConfirmed ? formSeenPhone.trim() : '';

    const normalizedProofs = formProofs.map((p) => ({
      ...p,
      listingId: editingListing.id,
      verificationId: editingListing.id,
      verifierUid: currentUserUid,
      seenPhone: cleanPhone,
    }));

    const existingProofIds = new Set(
      (localProofsByListing[editingListing.id] || []).map((p) => p.id)
    );
    const newProofs = normalizedProofs.filter((p) => !existingProofIds.has(p.id));

    const record: ListingVerificationRecord = {
      id: editingListing.id,
      listingId: editingListing.id,
      rastreaReference: formatRastreaReference(editingListing),
      portal: inferPortalName(editingListing),
      portalRef: formPortalRef.trim(),
      checkedUrl: formCheckedUrl.trim(),
      status: formStatus,
      verifierUid: currentUserUid,
      verifierName: currentUserName,
      sessionId: active.id,
      sessionStartedAt: active.startedAt,
      clickedAdAt: formClickedAt || nowIso,
      verifiedAt: nowIso,
      phoneConfirmed: formPhoneConfirmed && Boolean(cleanPhone),
      seenPhoneMasked: formPhoneConfirmed ? maskPhoneForBadge(cleanPhone) : '',
      advertiserNameConfirmed: formNameConfirmed && Boolean(formSeenName.trim()),
      seenAdvertiserName: formNameConfirmed ? formSeenName.trim() : '',
      hasDateTimeVisible: formHasDateTimeVisible,
      hasUrlVisible: formHasUrlVisible,
      hasContactVisible: formHasContactVisible,
      whatsappChecked: formWhatsappChecked,
      confirmedParticular: formConfirmedParticular,
      visitsAllowed: formVisitsAllowed,
      proofCount: normalizedProofs.length,
      proofIds: normalizedProofs.map((p) => p.id),
      notes: formNotes.trim(),
      source: 'local',
    };

    setIsSaving(true);
    try {
      await onSaveVerification(record, newProofs);
      setEditingListing(null);
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : 'Error al guardar la verificación.'
      );
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="mx-auto max-w-6xl px-3 py-5 sm:px-5">
      {/* Top Header */}
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[#e2e8f0] pb-4">
        <div className="min-w-0">
          <button
            type="button"
            onClick={onBackToSearch}
            className="inline-flex items-center gap-1.5 text-xs font-bold text-[#4f6278] hover:text-[#06143d]"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Volver al buscador</span>
          </button>
          <h1 className="mt-1 flex items-center gap-2 text-xl font-extrabold tracking-tight text-[#06143d] sm:text-2xl">
            <ShieldCheck className="h-6 w-6 text-[#0b7a4b]" />
            Panel de Verificador
          </h1>
          <p className="mt-0.5 text-xs text-[#64748b]">
            Registra tu jornada, abre cada anuncio guardando fecha/hora exacta y
            adjunta capturas demostrando URL, reloj del ordenador, nombre y
            teléfono del anunciante.
          </p>
        </div>

        {/* Active Shift Control */}
        <div
          className={`flex flex-wrap items-center gap-3 rounded-xl border px-4 py-3 ${
            activeSession
              ? 'border-[#86efac] bg-[#f0fdf4]'
              : 'border-[#d6dee8] bg-white'
          }`}
        >
          {activeSession ? (
            <>
              <div className="text-xs">
                <p className="flex items-center gap-1.5 font-extrabold text-[#15803d]">
                  <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-[#16a34a]" />
                  Jornada activa · <span className="font-mono tabular-nums">{elapsedFormatted}</span>
                </p>
                <p className="mt-0.5 text-[11px] text-[#166534] tabular-nums">
                  Inicio: {formatExactTimestampEs(activeSession.startedAt)} ·{' '}
                  {activeSession.adsOpenedCount} abiertos ·{' '}
                  {activeSession.adsVerifiedCount} verificados
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setEndNotes('');
                  setShowEndModal(true);
                }}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#dc2626] px-3.5 text-xs font-extrabold text-white hover:bg-[#b91c1c]"
              >
                <Square className="h-3.5 w-3.5 fill-current" />
                <span>Finalizar jornada</span>
              </button>
            </>
          ) : (
            <>
              <div className="text-xs">
                <p className="font-bold text-[#06143d]">Sin jornada iniciada</p>
                <p className="text-[11px] text-[#64748b]">
                  Pulsa para registrar tu fecha y hora de entrada
                </p>
              </div>
              <button
                type="button"
                onClick={onStartSession}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#0b7a4b] px-4 text-xs font-extrabold text-white hover:bg-[#09623d]"
              >
                <Play className="h-3.5 w-3.5 fill-current" />
                <span>Iniciar jornada</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* KPI Strip */}
      <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-5">
        <div className="rounded-lg border border-[#e2e8f0] bg-white px-3.5 py-3">
          <p className="text-[11px] font-semibold text-[#64748b]">Verificados</p>
          <p className="mt-1 text-xl font-extrabold text-[#06143d] tabular-nums">
            {summary.total}
          </p>
        </div>
        <div className="rounded-lg border border-[#e2e8f0] bg-white px-3.5 py-3">
          <p className="text-[11px] font-semibold text-[#0b7a4b]">Publicados</p>
          <p className="mt-1 text-xl font-extrabold text-[#0b7a4b] tabular-nums">
            {summary.published}
          </p>
        </div>
        <div className="rounded-lg border border-[#e2e8f0] bg-white px-3.5 py-3">
          <p className="text-[11px] font-semibold text-[#b91c1c]">No disponibles</p>
          <p className="mt-1 text-xl font-extrabold text-[#b91c1c] tabular-nums">
            {summary.unavailable}
          </p>
        </div>
        <div className="rounded-lg border border-[#e2e8f0] bg-white px-3.5 py-3">
          <p className="text-[11px] font-semibold text-[#b45309]">Sin contacto</p>
          <p className="mt-1 text-xl font-extrabold text-[#b45309] tabular-nums">
            {summary.noContact}
          </p>
        </div>
        <div className="col-span-2 rounded-lg border border-[#e2e8f0] bg-white px-3.5 py-3 sm:col-span-1">
          <p className="text-[11px] font-semibold text-[#64748b]">Capturas prueba</p>
          <p className="mt-1 text-xl font-extrabold text-[#0073b7] tabular-nums">
            {summary.proofs}
          </p>
        </div>
      </div>

      {/* Tabs */}
      <div className="mt-5 flex flex-wrap gap-1 rounded-lg bg-[#e9edf3] p-1">
        {(
          [
            { id: 'listado', label: `Listado de anuncios (${filteredListings.length})` },
            { id: 'verificadas', label: `Verificados (${verifiedList.length})` },
            { id: 'jornadas', label: `Jornadas (${visibleSessions.length})` },
          ] as const
        ).map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`h-9 rounded-md px-3.5 text-xs font-bold transition-colors ${
              tab === t.id
                ? 'bg-white text-[#06143d] shadow-sm'
                : 'text-[#4f6278] hover:text-[#06143d]'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Tab Content */}
      <div className="mt-4 rounded-xl border border-[#e2e8f0] bg-white">
        {tab === 'listado' && (
          <div>
            <div className="flex flex-wrap items-center gap-2 border-b border-[#e2e8f0] p-4">
              <div className="relative min-w-[220px] flex-1">
                <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-[#94a3b8]" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Buscar por ref, ciudad, calle, teléfono o ref. portal..."
                  className="h-9 w-full rounded-lg border border-[#d6dee8] pl-9 pr-3 text-xs text-[#06143d] focus:border-[#06143d] focus:outline-none"
                />
              </div>
              <select
                value={statusFilter}
                onChange={(e) =>
                  setStatusFilter(e.target.value as 'all' | 'pendiente' | VerificationStatus)
                }
                className="h-9 rounded-lg border border-[#d6dee8] bg-white px-3 text-xs font-semibold text-[#06143d]"
              >
                <option value="all">Todos los estados</option>
                <option value="pendiente">Pendientes de verificar</option>
                <option value="publicado">Publicados y activos</option>
                <option value="no_disponible">No disponibles / retirados</option>
                <option value="sin_contacto">Sin contacto / teléfono</option>
                <option value="dudoso">En revisión</option>
              </select>
            </div>

            <div className="divide-y divide-[#f1f5f9]">
              {filteredListings.slice(0, visibleCount).map((listing) => {
                const ver = verifications[listing.id];
                const clickedAt = adClickTimestamps[listing.id] || ver?.clickedAdAt;
                const rastreaRef = formatRastreaReference(listing);
                const portalRef =
                  ver?.portalRef ||
                  extractPortalRefFromUrl(listing.listingUrl, listing.reference);
                const ownerName = getOwnerDisplayName(listing.advertiserName);
                const safeUrl = normalizeSafeListingUrl(listing.listingUrl);

                return (
                  <div
                    key={listing.id}
                    className="flex flex-col gap-3 p-4 transition-colors hover:bg-[#f8fafc] sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0 flex-1 space-y-1 text-xs">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded bg-[#fff0ee] px-2 py-0.5 text-[11px] font-bold text-[#ff4d36]">
                          {listing.type}
                        </span>
                        <strong className="font-mono text-[#06143d]">
                          Ref. {rastreaRef}
                        </strong>
                        {portalRef && (
                          <span className="font-mono text-[11px] text-[#475569]">
                            Portal: {portalRef}
                          </span>
                        )}
                        <span className="font-extrabold text-[#06143d] tabular-nums">
                          {listing.price} €/mes
                        </span>
                        {ver && (
                          <span
                            className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[10px] font-bold ${
                              ver.status === 'publicado'
                                ? 'border-[#9ae0be] bg-[#e6f7ef] text-[#0b7a4b]'
                                : ver.status === 'no_disponible'
                                ? 'border-[#fecaca] bg-[#fef2f2] text-[#b91c1c]'
                                : 'border-[#fde68a] bg-[#fffbeb] text-[#b45309]'
                            }`}
                          >
                            {ver.status === 'publicado' ? (
                              <CheckCircle2 className="h-3 w-3" />
                            ) : ver.status === 'no_disponible' ? (
                              <XCircle className="h-3 w-3" />
                            ) : (
                              <AlertTriangle className="h-3 w-3" />
                            )}
                            {VERIFICATION_STATUS_LABELS[ver.status]} · {ver.proofCount} captura
                            {ver.proofCount === 1 ? '' : 's'}
                          </span>
                        )}
                      </div>

                      <p className="text-[#334155]">
                        <strong>{listing.neighborhood || listing.city}</strong>, {listing.city}{' '}
                        {listing.street ? `· ${listing.street}` : ''}
                      </p>

                      <p className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-[#64748b] tabular-nums">
                        <span>
                          Anunciante: <strong className="text-[#06143d]">{ownerName || 'No indicado'}</strong>
                        </span>
                        <span>
                          Tel: <strong className="font-mono text-[#06143d]">{listing.phoneFull || '—'}</strong>
                        </span>
                        {clickedAt && (
                          <span className="text-[#0369a1]">
                            Abierto: {formatExactTimestampEs(clickedAt)}
                          </span>
                        )}
                        {ver && (
                          <span className="text-[#0b7a4b]">
                            Verificado: {formatExactTimestampEs(ver.verifiedAt)}
                          </span>
                        )}
                      </p>
                    </div>

                    <div className="flex shrink-0 flex-wrap items-center gap-2">
                      {safeUrl ? (
                        <button
                          type="button"
                          onClick={() => handleOpenAdClick(listing)}
                          className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#0073b7] px-3.5 text-xs font-extrabold text-white hover:bg-[#005f96]"
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                          <span>Entrar al anuncio</span>
                        </button>
                      ) : (
                        <span className="text-[11px] text-[#94a3b8]">Sin URL</span>
                      )}

                      <button
                        type="button"
                        onClick={() => openVerificationModal(listing)}
                        className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#06143d] bg-white px-3 text-xs font-bold text-[#06143d] hover:bg-[#f4f6f9]"
                      >
                        <ImagePlus className="h-3.5 w-3.5" />
                        <span>{ver ? 'Editar prueba' : 'Subir prueba'}</span>
                      </button>

                      {ver && (
                        <button
                          type="button"
                          onClick={() =>
                            onOpenProofModal(ver, `${listing.type} en ${listing.city} · Ref. ${rastreaRef}`)
                          }
                          className="inline-flex h-9 items-center gap-1 rounded-lg border border-[#9ae0be] bg-[#e6f7ef] px-2.5 text-xs font-bold text-[#0b7a4b] hover:bg-[#d1fae5]"
                        >
                          <Eye className="h-3.5 w-3.5" />
                          <span>Ver</span>
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}

              {filteredListings.length === 0 && (
                <p className="p-8 text-center text-sm text-[#64748b]">
                  No hay anuncios que coincidan con ese filtro.
                </p>
              )}
            </div>

            {filteredListings.length > visibleCount && (
              <div className="border-t border-[#e2e8f0] p-4 text-center">
                <button
                  type="button"
                  onClick={() => setVisibleCount((prev) => prev + 40)}
                  className="h-9 rounded-lg border border-[#d6dee8] bg-white px-5 text-xs font-bold text-[#06143d] hover:bg-[#f4f6f9]"
                >
                  Mostrar más (quedan {filteredListings.length - visibleCount})
                </button>
              </div>
            )}
          </div>
        )}

        {tab === 'verificadas' && (
          <div className="overflow-x-auto">
            {verifiedList.length === 0 ? (
              <p className="p-10 text-center text-sm text-[#64748b]">
                Todavía no hay anuncios verificados registrados.
              </p>
            ) : (
              <table className="w-full min-w-[820px] border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-[#e2e8f0] bg-[#f8fafc] text-[11px] font-bold text-[#475569]">
                    <th className="px-4 py-2.5">Ref. / Portal</th>
                    <th className="px-3 py-2.5">Estado</th>
                    <th className="px-3 py-2.5">Verificador</th>
                    <th className="px-3 py-2.5">Entró al anuncio</th>
                    <th className="px-3 py-2.5">Guardó prueba</th>
                    <th className="px-3 py-2.5">Contacto / Tel.</th>
                    <th className="px-3 py-2.5 text-center">Capturas</th>
                    <th className="px-4 py-2.5 text-right">Acción</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#f1f5f9]">
                  {verifiedList.map((v) => (
                    <tr key={v.id} className="hover:bg-[#f8fafc]">
                      <td className="px-4 py-3">
                        <p className="font-mono font-bold text-[#06143d]">
                          {v.rastreaReference || v.listingId}
                        </p>
                        <p className="text-[11px] text-[#64748b]">
                          {v.portal} · {v.portalRef || '—'}
                        </p>
                      </td>
                      <td className="px-3 py-3 font-bold">
                        <span
                          className={
                            v.status === 'publicado'
                              ? 'text-[#0b7a4b]'
                              : v.status === 'no_disponible'
                              ? 'text-[#b91c1c]'
                              : 'text-[#b45309]'
                          }
                        >
                          {VERIFICATION_STATUS_LABELS[v.status]}
                        </span>
                      </td>
                      <td className="px-3 py-3 text-[#334155]">{v.verifierName}</td>
                      <td className="px-3 py-3 text-[#0369a1] tabular-nums">
                        {formatExactTimestampEs(v.clickedAdAt)}
                      </td>
                      <td className="px-3 py-3 text-[#06143d] tabular-nums">
                        {formatExactTimestampEs(v.verifiedAt)}
                      </td>
                      <td className="px-3 py-3">
                        <p className="font-semibold text-[#06143d]">
                          {v.advertiserNameConfirmed ? v.seenAdvertiserName || 'Sí' : 'Sin nombre'}
                        </p>
                        <p className="font-mono text-[11px] text-[#64748b]">
                          {v.phoneConfirmed ? v.seenPhoneMasked || 'Confirmado' : 'Sin teléfono'}
                        </p>
                      </td>
                      <td className="px-3 py-3 text-center font-bold text-[#06143d] tabular-nums">
                        {v.proofCount}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <button
                          type="button"
                          onClick={() => onOpenProofModal(v)}
                          className="h-7 rounded border border-[#9ae0be] bg-[#e6f7ef] px-2.5 text-[11px] font-bold text-[#0b7a4b] hover:bg-[#d1fae5]"
                        >
                          Ver prueba
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}

        {tab === 'jornadas' && (
          <div className="overflow-x-auto">
            {visibleSessions.length === 0 ? (
              <p className="p-10 text-center text-sm text-[#64748b]">
                Todavía no hay jornadas de verificación registradas.
              </p>
            ) : (
              <table className="w-full min-w-[740px] border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-[#e2e8f0] bg-[#f8fafc] text-[11px] font-bold text-[#475569]">
                    <th className="px-4 py-2.5">Verificador</th>
                    <th className="px-3 py-2.5">Entrada (fecha/hora)</th>
                    <th className="px-3 py-2.5">Salida (fecha/hora)</th>
                    <th className="px-3 py-2.5">Duración</th>
                    <th className="px-3 py-2.5 text-center">Anuncios abiertos</th>
                    <th className="px-3 py-2.5 text-center">Verificados</th>
                    <th className="px-4 py-2.5">Estado</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#f1f5f9]">
                  {visibleSessions.map((s) => (
                    <tr key={s.id} className="hover:bg-[#f8fafc]">
                      <td className="px-4 py-3">
                        <p className="font-bold text-[#06143d]">{s.verifierName}</p>
                        <p className="text-[11px] text-[#64748b]">{s.verifierEmail}</p>
                      </td>
                      <td className="px-3 py-3 text-[#06143d] tabular-nums">
                        {formatExactTimestampEs(s.startedAt)}
                      </td>
                      <td className="px-3 py-3 text-[#475569] tabular-nums">
                        {s.endedAt ? formatExactTimestampEs(s.endedAt) : 'En curso'}
                      </td>
                      <td className="px-3 py-3 font-semibold text-[#06143d] tabular-nums">
                        {formatDurationMs(getSessionDurationMs(s, nowTick))}
                      </td>
                      <td className="px-3 py-3 text-center font-semibold text-[#0369a1] tabular-nums">
                        {s.adsOpenedCount}
                      </td>
                      <td className="px-3 py-3 text-center font-extrabold text-[#0b7a4b] tabular-nums">
                        {s.adsVerifiedCount}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`font-bold ${
                            s.status === 'activa' ? 'text-[#0b7a4b]' : 'text-[#64748b]'
                          }`}
                        >
                          {s.status === 'activa' ? 'Activa' : 'Finalizada'}
                        </span>
                        {s.notes && (
                          <p className="mt-0.5 max-w-[200px] truncate text-[11px] text-[#64748b]">
                            {s.notes}
                          </p>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}
      </div>

      {/* Verification Form Modal */}
      {editingListing && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#06143d]/60 p-3 backdrop-blur-[1px] sm:p-5"
          role="dialog"
          aria-modal="true"
          aria-label="Registrar verificación de anuncio"
          onPaste={handlePaste}
        >
          <div className="max-h-[94vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-[#d6dee8] bg-white shadow-2xl">
            <div className="sticky top-0 z-10 flex items-start justify-between gap-3 border-b border-[#e2e8f0] bg-white px-5 py-4">
              <div className="min-w-0">
                <p className="text-[11px] font-extrabold tracking-wide text-[#0b7a4b] uppercase">
                  Registro de verificación con prueba
                </p>
                <h2 className="mt-0.5 truncate font-display text-lg font-extrabold text-[#06143d]">
                  {editingListing.type} en {editingListing.city} · Ref.{' '}
                  {formatRastreaReference(editingListing)}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setEditingListing(null)}
                aria-label="Cerrar"
                className="rounded-lg p-1.5 text-[#64748b] hover:bg-[#f4f6f9]"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleSaveForm} className="space-y-4 p-5">
              {/* Auto timestamps */}
              <div className="grid gap-2 rounded-lg border border-[#bae6fd] bg-[#f0f9ff] p-3 text-xs sm:grid-cols-2">
                <div className="flex items-center gap-2 text-[#0c4a6e]">
                  <CalendarClock className="h-4 w-4 shrink-0" />
                  <div>
                    <p className="text-[10px] font-semibold uppercase">
                      Inicio jornada
                    </p>
                    <p className="font-extrabold tabular-nums">
                      {activeSession
                        ? formatExactTimestampEs(activeSession.startedAt)
                        : 'Se iniciará al guardar'}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2 text-[#0c4a6e]">
                  <Clock className="h-4 w-4 shrink-0" />
                  <div>
                    <p className="text-[10px] font-semibold uppercase">
                      Hora clic «Entrar al anuncio»
                    </p>
                    <p className="font-extrabold tabular-nums">
                      {formatExactTimestampEs(formClickedAt)}
                    </p>
                  </div>
                </div>
              </div>

              {/* Screenshot requirements reminder */}
              <div className="rounded-lg border border-[#fde68a] bg-[#fffbeb] px-3.5 py-2.5 text-xs text-[#92400e]">
                <p className="font-extrabold">
                  Qué debe verse en el pantallazo de prueba:
                </p>
                <p className="mt-1 leading-relaxed">
                  1) <strong>URL del anuncio abierta arriba</strong> · 2){' '}
                  <strong>Fecha y hora de tu ordenador abajo</strong> · 3){' '}
                  <strong>Baja hasta donde pone quién anuncia</strong> (nombre si
                  tiene y <strong>teléfono</strong>) · 4){' '}
                  <strong>Referencia del portal</strong>.
                </p>
              </div>

              {/* Result & Portal Ref */}
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block">
                  <span className="text-xs font-bold text-[#06143d]">
                    Resultado de la verificación
                  </span>
                  <select
                    value={formStatus}
                    onChange={(e) => setFormStatus(e.target.value as VerificationStatus)}
                    className="mt-1 h-9 w-full rounded-lg border border-[#d6dee8] bg-white px-2.5 text-xs font-semibold text-[#06143d]"
                  >
                    <option value="publicado">Publicado y activo</option>
                    <option value="no_disponible">No disponible / retirado</option>
                    <option value="sin_contacto">Sin teléfono / contacto oculto</option>
                    <option value="dudoso">Pendiente de revisión</option>
                  </select>
                </label>

                <label className="block">
                  <span className="text-xs font-bold text-[#06143d]">
                    Referencia del anuncio en el portal
                  </span>
                  <input
                    type="text"
                    value={formPortalRef}
                    onChange={(e) => setFormPortalRef(e.target.value)}
                    placeholder="Ej.: ID-104928374"
                    className="mt-1 h-9 w-full rounded-lg border border-[#d6dee8] px-3 font-mono text-xs text-[#06143d]"
                  />
                </label>

                <label className="block sm:col-span-2">
                  <span className="text-xs font-bold text-[#06143d]">
                    URL del anuncio comprobada
                  </span>
                  <input
                    type="url"
                    value={formCheckedUrl}
                    onChange={(e) => setFormCheckedUrl(e.target.value)}
                    placeholder="https://..."
                    className="mt-1 h-9 w-full rounded-lg border border-[#d6dee8] px-3 font-mono text-xs text-[#06143d]"
                  />
                </label>
              </div>

              {/* Contact confirmation */}
              <div className="grid gap-3 rounded-lg border border-[#e2e8f0] bg-[#f8fafc] p-3.5 sm:grid-cols-2">
                <div className="space-y-2">
                  <label className="flex cursor-pointer items-center gap-2 text-xs font-bold text-[#06143d]">
                    <input
                      type="checkbox"
                      checked={formNameConfirmed}
                      onChange={(e) => setFormNameConfirmed(e.target.checked)}
                      className="h-4 w-4 accent-[#0b7a4b]"
                    />
                    <span>Se veía el nombre del anunciante</span>
                  </label>
                  <input
                    type="text"
                    disabled={!formNameConfirmed}
                    value={formSeenName}
                    onChange={(e) => setFormSeenName(e.target.value)}
                    placeholder="Nombre visible en el portal (si tiene)"
                    className="h-9 w-full rounded-lg border border-[#d6dee8] bg-white px-3 text-xs text-[#06143d] disabled:bg-slate-100"
                  />
                </div>

                <div className="space-y-2">
                  <label className="flex cursor-pointer items-center gap-2 text-xs font-bold text-[#06143d]">
                    <input
                      type="checkbox"
                      checked={formPhoneConfirmed}
                      onChange={(e) => setFormPhoneConfirmed(e.target.checked)}
                      className="h-4 w-4 accent-[#0b7a4b]"
                    />
                    <span>Se veía el teléfono del contacto</span>
                  </label>
                  <input
                    type="text"
                    disabled={!formPhoneConfirmed}
                    value={formSeenPhone}
                    onChange={(e) => setFormSeenPhone(e.target.value)}
                    placeholder="600 000 000"
                    className="h-9 w-full rounded-lg border border-[#d6dee8] bg-white px-3 font-mono text-xs text-[#06143d] disabled:bg-slate-100"
                  />
                </div>
              </div>

              {/* Verification Checklist */}
              <div className="space-y-2">
                <p className="text-xs font-bold text-[#06143d]">
                  Confirma que en tus capturas se ve:
                </p>
                <div className="grid gap-2 text-xs sm:grid-cols-3">
                  <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-[#dce3ec] px-3 py-2">
                    <input
                      type="checkbox"
                      checked={formHasUrlVisible}
                      onChange={(e) => setFormHasUrlVisible(e.target.checked)}
                      className="h-4 w-4 accent-[#0b7a4b]"
                    />
                    <span>URL abierta arriba</span>
                  </label>
                  <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-[#dce3ec] px-3 py-2">
                    <input
                      type="checkbox"
                      checked={formHasDateTimeVisible}
                      onChange={(e) => setFormHasDateTimeVisible(e.target.checked)}
                      className="h-4 w-4 accent-[#0b7a4b]"
                    />
                    <span>Fecha y hora abajo</span>
                  </label>
                  <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-[#dce3ec] px-3 py-2">
                    <input
                      type="checkbox"
                      checked={formHasContactVisible}
                      onChange={(e) => setFormHasContactVisible(e.target.checked)}
                      className="h-4 w-4 accent-[#0b7a4b]"
                    />
                    <span>Nombre y teléfono</span>
                  </label>
                </div>
              </div>

              {/* WhatsApp Web conversation check */}
              {(() => {
                const phoneDigits = (formSeenPhone || '').replace(/\D/g, '');
                const waDigits =
                  phoneDigits.length === 9 && /^[6789]/.test(phoneDigits)
                    ? `34${phoneDigits}`
                    : phoneDigits;
                const waText = 'Hola, ¿se puede visitar? ¿Es particular, verdad?';
                const waWebUrl = waDigits
                  ? `https://web.whatsapp.com/send?phone=${waDigits}&text=${encodeURIComponent(waText)}`
                  : '';

                return (
                  <div className="space-y-2.5 rounded-xl border border-[#9ae0be] bg-[#ecfdf5] p-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="flex items-center gap-1.5 text-xs font-extrabold text-[#065f46]">
                          <MessageCircle className="h-4 w-4 shrink-0" />
                          <span>Comprobación por WhatsApp Web</span>
                        </p>
                        <p className="mt-0.5 text-[11px] text-[#065f46]/85">
                          Envía: «{waText}» y pega abajo el pantallazo de la conversación
                          seleccionando el tipo «Conversación de WhatsApp Web».
                        </p>
                      </div>
                      {waWebUrl && (
                        <a
                          href={waWebUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-[#25D366] px-3 text-xs font-extrabold text-white transition-colors hover:bg-[#1da851]"
                        >
                          <MessageCircle className="h-3.5 w-3.5" />
                          <span>Abrir WhatsApp Web</span>
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      )}
                    </div>

                    <div className="grid gap-2 text-xs sm:grid-cols-3">
                      <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-[#9ae0be] bg-white px-3 py-2">
                        <input
                          type="checkbox"
                          checked={formWhatsappChecked}
                          onChange={(e) => setFormWhatsappChecked(e.target.checked)}
                          className="h-4 w-4 accent-[#0b7a4b]"
                        />
                        <span className="font-semibold text-[#065f46]">
                          WhatsApp adjuntado
                        </span>
                      </label>
                      <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-[#9ae0be] bg-white px-3 py-2">
                        <input
                          type="checkbox"
                          checked={formConfirmedParticular}
                          onChange={(e) => setFormConfirmedParticular(e.target.checked)}
                          className="h-4 w-4 accent-[#0b7a4b]"
                        />
                        <span className="font-semibold text-[#065f46]">
                          Es particular
                        </span>
                      </label>
                      <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-[#9ae0be] bg-white px-3 py-2">
                        <input
                          type="checkbox"
                          checked={formVisitsAllowed}
                          onChange={(e) => setFormVisitsAllowed(e.target.checked)}
                          className="h-4 w-4 accent-[#0b7a4b]"
                        />
                        <span className="font-semibold text-[#065f46]">
                          Se puede visitar
                        </span>
                      </label>
                    </div>
                  </div>
                );
              })()}

              {/* Drag / Upload / Paste Screenshots */}
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-bold text-[#06143d]">
                    Pantallazos de prueba ({formProofs.length}/8)
                  </span>
                  <span className="inline-flex items-center gap-1 text-[11px] text-[#64748b]">
                    <ClipboardPaste className="h-3.5 w-3.5" />
                    Puedes pegar directamente con Ctrl+V
                  </span>
                </div>

                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setIsDragging(true);
                  }}
                  onDragLeave={() => setIsDragging(false)}
                  onDrop={handleDrop}
                  className={`flex flex-col items-center justify-center rounded-xl border-2 border-dashed px-4 py-5 text-center transition-colors ${
                    isDragging
                      ? 'border-[#0b7a4b] bg-[#ecfdf5]'
                      : 'border-[#cbd5e1] bg-[#f8fafc]'
                  }`}
                >
                  <Upload className="h-6 w-6 text-[#64748b]" />
                  <p className="mt-1.5 text-xs font-bold text-[#06143d]">
                    Arrastra tus pantallazos aquí o pulsa para seleccionarlos
                  </p>
                  <p className="mt-0.5 text-[11px] text-[#64748b]">
                    Se optimizan automáticamente manteniendo legibles la URL, la
                    hora y el teléfono.
                  </p>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    multiple
                    onChange={handleFileChange}
                    className="sr-only"
                  />
                  <button
                    type="button"
                    disabled={isUploading}
                    onClick={() => fileInputRef.current?.click()}
                    className="mt-3 inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#06143d] px-4 text-xs font-bold text-white hover:bg-[#102766] disabled:opacity-60"
                  >
                    <ImagePlus className="h-3.5 w-3.5" />
                    <span>{isUploading ? 'Optimizando...' : 'Adjuntar capturas'}</span>
                  </button>
                </div>

                {formProofs.length > 0 && (
                  <div className="grid gap-3 sm:grid-cols-2">
                    {formProofs.map((proof, idx) => (
                      <div
                        key={proof.id}
                        className="rounded-xl border border-[#dce3ec] bg-white p-2.5"
                      >
                        <div className="relative aspect-video overflow-hidden rounded-lg bg-slate-100">
                          <img
                            src={proof.dataUrl}
                            alt={`Captura ${idx + 1}`}
                            className="h-full w-full object-contain"
                          />
                          <button
                            type="button"
                            onClick={() => {
                              setFormProofs((prev) => prev.filter((p) => p.id !== proof.id));
                              if (editingListing) {
                                onDeleteProof(editingListing.id, proof.id);
                              }
                            }}
                            aria-label="Eliminar captura"
                            className="absolute top-1.5 right-1.5 rounded-md bg-[#dc2626] p-1 text-white shadow hover:bg-[#b91c1c]"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                        <div className="mt-2 space-y-1.5">
                          <select
                            value={proof.kind}
                            onChange={(e) => {
                              const nextKind = e.target.value as VerificationProofKind;
                              setFormProofs((prev) =>
                                prev.map((p) =>
                                  p.id === proof.id ? { ...p, kind: nextKind } : p
                                )
                              );
                            }}
                            className="h-8 w-full rounded border border-[#d6dee8] bg-white px-2 text-[11px] font-semibold text-[#06143d]"
                          >
                            {Object.entries(VERIFICATION_PROOF_KIND_LABELS).map(
                              ([k, label]) => (
                                <option key={k} value={k}>
                                  {label}
                                </option>
                              )
                            )}
                          </select>
                          <input
                            type="text"
                            value={proof.caption}
                            onChange={(e) => {
                              const val = e.target.value;
                              setFormProofs((prev) =>
                                prev.map((p) =>
                                  p.id === proof.id ? { ...p, caption: val } : p
                                )
                              );
                            }}
                            placeholder="Nota opcional de la captura..."
                            className="h-8 w-full rounded border border-[#d6dee8] px-2 text-[11px] text-[#06143d]"
                          />
                          <p className="text-[10px] text-[#64748b] tabular-nums">
                            {proof.width}×{proof.height}px ·{' '}
                            {Math.round((proof.sizeBytes || 0) / 1024)} KB
                          </p>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <label className="block">
                <span className="text-xs font-bold text-[#06143d]">
                  Observaciones (opcional)
                </span>
                <textarea
                  rows={2}
                  value={formNotes}
                  onChange={(e) => setFormNotes(e.target.value)}
                  placeholder="Ej.: Anuncio activo con teléfono particular y nombre Marta visible..."
                  className="mt-1 w-full rounded-lg border border-[#d6dee8] px-3 py-2 text-xs text-[#06143d]"
                />
              </label>

              {formError && (
                <p className="rounded-lg border border-[#fecaca] bg-[#fef2f2] px-3 py-2 text-xs font-semibold text-[#b91c1c]">
                  {formError}
                </p>
              )}

              <div className="flex items-center justify-end gap-2 border-t border-[#e2e8f0] pt-4">
                <button
                  type="button"
                  onClick={() => setEditingListing(null)}
                  className="h-9 rounded-lg border border-[#d6dee8] bg-white px-4 text-xs font-bold text-[#475569] hover:bg-[#f4f6f9]"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={isSaving || isUploading}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#0b7a4b] px-5 text-xs font-extrabold text-white hover:bg-[#09623d] disabled:opacity-60"
                >
                  <ShieldCheck className="h-4 w-4" />
                  <span>{isSaving ? 'Guardando...' : 'Guardar verificación'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* End Shift Confirmation Modal */}
      {showEndModal && activeSession && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#06143d]/55 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Finalizar jornada de verificación"
        >
          <div className="w-full max-w-md rounded-xl border border-[#d6dee8] bg-white p-5 shadow-2xl">
            <h3 className="font-display text-base font-extrabold text-[#06143d]">
              Finalizar jornada de trabajo
            </h3>
            <p className="mt-1 text-xs text-[#64748b] tabular-nums">
              Inicio: {formatExactTimestampEs(activeSession.startedAt)} · Tiempo:{' '}
              <strong className="text-[#06143d]">{elapsedFormatted}</strong>
            </p>
            <p className="mt-1 text-xs text-[#64748b] tabular-nums">
              Anuncios abiertos: <strong>{activeSession.adsOpenedCount}</strong> ·
              Verificados: <strong>{activeSession.adsVerifiedCount}</strong>
            </p>
            <label className="mt-3 block">
              <span className="text-xs font-bold text-[#06143d]">
                Resumen / notas de cierre (opcional)
              </span>
              <textarea
                rows={2}
                value={endNotes}
                onChange={(e) => setEndNotes(e.target.value)}
                placeholder="Ej.: Revisados los nuevos de Valencia capital..."
                className="mt-1 w-full rounded-lg border border-[#d6dee8] px-3 py-2 text-xs text-[#06143d]"
              />
            </label>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowEndModal(false)}
                className="h-9 rounded-lg border border-[#d6dee8] px-4 text-xs font-bold text-[#475569]"
              >
                Seguir trabajando
              </button>
              <button
                type="button"
                onClick={() => {
                  onEndSession(activeSession.id, endNotes.trim());
                  setShowEndModal(false);
                }}
                className="h-9 rounded-lg bg-[#dc2626] px-4 text-xs font-extrabold text-white hover:bg-[#b91c1c]"
              >
                Cerrar jornada
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
