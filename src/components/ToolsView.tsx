import React, { useEffect, useRef, useState } from 'react';
import { APIProvider, AdvancedMarker, Map as GoogleMap, Pin } from '@vis.gl/react-google-maps';
import {
  Camera,
  Check,
  CheckSquare,
  CloudUpload,
  ExternalLink,
  Mail,
  MapPin,
  MessageSquare,
  Mic,
  MicOff,
  Pin as PinIcon,
  Plus,
  ScanLine,
  Search,
  Send,
  Square,
  StickyNote,
  Trash2,
  Upload,
  Users,
  X,
} from 'lucide-react';
import type {
  ContactCategory,
  DeptContact,
  DeptForm,
  DeptNote,
  DeptSettings,
  GroundedPlace,
  NoteColor,
} from '../types';
import {
  archiveBlobToGoogleDrive,
  CHAT_CONSOLE_CONFIG_URL,
  getWorkspaceAccessToken,
  importGoogleWorkspaceContacts,
  listGoogleChatSpaces,
  sendGoogleChatMessage,
  type GoogleChatSpace,
} from '../services/workspaceAuth';
import { startSpeechDictation, type DictationHandle } from '../services/liveAudio';
import { buildShareableFormUrl, formatAnnouncementPost } from '../utils/deptLogic';
import { compressImageFileToDataUrl } from '../utils/mobileFileShare';
import { ConfirmDialog } from './ConfirmDialog';

export type ToolSubTab = 'scanner' | 'maps' | 'contacts' | 'notes';

interface ToolsViewProps {
  activeSubTab: ToolSubTab;
  onChangeSubTab: (tab: ToolSubTab) => void;
  forms: DeptForm[];
  contacts: DeptContact[];
  notes: DeptNote[];
  settings: DeptSettings;
  attachVenueFormId: string | null;
  onClearAttachVenueFormId: () => void;
  onAppendScannedRows: (formId: string, rows: Array<Record<string, string>>) => void;
  onAttachVenueToForm: (
    formId: string,
    venue: string,
    venueMapUrl: string,
    latLng?: { lat: number; lng: number }
  ) => void;
  onAddContact: (contact: DeptContact) => void;
  onUpdateContact: (contact: DeptContact) => void;
  onDeleteContact: (id: string) => void;
  onMergeContacts: (newContacts: DeptContact[]) => void;
  onAddNote: (note: DeptNote) => void;
  onUpdateNote: (note: DeptNote) => void;
  onDeleteNote: (id: string) => void;
  onToast: (message: string, type?: 'success' | 'info' | 'warning' | 'error') => void;
  onRequestGoogleSignIn: () => void;
}

const NOTE_BG_MAP: Record<NoteColor, string> = {
  white: 'bg-white border-slate-200',
  sage: 'bg-[#F4FAF0] border-[#CFE6BE]',
  amber: 'bg-amber-50/80 border-amber-200',
  sky: 'bg-sky-50/80 border-sky-200',
  rose: 'bg-rose-50/80 border-rose-200',
};

const MAPS_API_KEY = (import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined)?.trim() || '';

export const ToolsView: React.FC<ToolsViewProps> = ({
  activeSubTab,
  onChangeSubTab,
  forms,
  contacts,
  notes,
  settings,
  attachVenueFormId,
  onClearAttachVenueFormId,
  onAppendScannedRows,
  onAttachVenueToForm,
  onAddContact,
  onUpdateContact,
  onDeleteContact,
  onMergeContacts,
  onAddNote,
  onUpdateNote,
  onDeleteNote,
  onToast,
  onRequestGoogleSignIn,
}) => {
  // === 1. Image-to-Sheet Scanner State ===
  const [scanTargetFormId, setScanTargetFormId] = useState(forms[0]?.id || '');
  const [scanPreviewUrl, setScanPreviewUrl] = useState<string>('');
  const [scanMimeType, setScanMimeType] = useState('image/jpeg');
  const [isScanning, setIsScanning] = useState(false);
  const [scanHeaders, setScanHeaders] = useState<string[]>([]);
  const [scanRows, setScanRows] = useState<string[][]>([]);
  const [scanMeta, setScanMeta] = useState<{ documentType: string; confidenceNote: string } | null>(null);

  // === 2. Campus & Event Maps State ===
  const [mapQuery, setMapQuery] = useState('');
  const [mapSearching, setMapSearching] = useState(false);
  const [mapResultText, setMapResultText] = useState('');
  const [groundedPlaces, setGroundedPlaces] = useState<GroundedPlace[]>([]);
  const [mapTargetFormId, setMapTargetFormId] = useState(attachVenueFormId || forms[0]?.id || '');
  const [pinnedCoord, setPinnedCoord] = useState<{ lat: number; lng: number } | null>(null);
  const [customVenueName, setCustomVenueName] = useState('');

  // === 3. Contacts & Google Chat State ===
  const [contactSearch, setContactSearch] = useState('');
  const [contactCategory, setContactCategory] = useState<'All' | ContactCategory>('All');
  const [contactFormOpen, setContactFormOpen] = useState(false);
  const [editingContact, setEditingContact] = useState<DeptContact | null>(null);
  const [contactDraft, setContactDraft] = useState<Omit<DeptContact, 'id'>>({
    name: '',
    role: '',
    category: 'Faculty',
    semester: '',
    section: '',
    whatsapp: '',
    email: '',
    chatHandle: '',
  });
  const [dispatchFormId, setDispatchFormId] = useState(forms[0]?.id || '');
  const [chatSpaces, setChatSpaces] = useState<GoogleChatSpace[]>([]);
  const [selectedSpace, setSelectedSpace] = useState('');
  const [chatMessage, setChatMessage] = useState('');
  const [chatError, setChatError] = useState('');
  const [loadingSpaces, setLoadingSpaces] = useState(false);
  const [confirmChatSend, setConfirmChatSend] = useState(false);
  const [importingContacts, setImportingContacts] = useState(false);

  // === 4. Quick Notes State ===
  const [noteTitle, setNoteTitle] = useState('');
  const [noteContent, setNoteContent] = useState('');
  const [noteColor, setNoteColor] = useState<NoteColor>('sage');
  const [noteDueDate, setNoteDueDate] = useState('');
  const [noteCheckDraft, setNoteCheckDraft] = useState('');
  const [noteDictating, setNoteDictating] = useState(false);
  const [confirmNotesBackup, setConfirmNotesBackup] = useState(false);
  const noteDictationRef = useRef<DictationHandle | null>(null);

  useEffect(() => {
    if (attachVenueFormId) {
      setMapTargetFormId(attachVenueFormId);
    }
  }, [attachVenueFormId]);

  useEffect(() => {
    return () => {
      noteDictationRef.current?.stop();
    };
  }, []);

  // === Scanner Handlers ===
  const handleScanFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const optimized = await compressImageFileToDataUrl(file, {
        maxDim: 1600,
        preserveAlpha: false,
        quality: 0.85,
      });
      setScanMimeType('image/jpeg');
      setScanPreviewUrl(optimized);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to read image.', 'error');
    }
  };

  const handleAnalyzeImage = async () => {
    if (!scanPreviewUrl) {
      onToast('Upload or capture an image first.', 'warning');
      return;
    }
    setIsScanning(true);
    try {
      const targetForm = forms.find((f) => f.id === scanTargetFormId);
      const res = await fetch('/api/gemini/scan-image', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageBase64: scanPreviewUrl,
          mimeType: scanMimeType,
          targetFields: targetForm ? targetForm.fields.map((f) => f.label) : [],
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Image scan failed.');
      setScanHeaders(Array.isArray(data.headers) ? data.headers : []);
      setScanRows(Array.isArray(data.rows) ? data.rows : []);
      setScanMeta({
        documentType: data.documentType || 'Scanned Document',
        confidenceNote: data.confidenceNote || '',
      });
      onToast(`Extracted ${Array.isArray(data.rows) ? data.rows.length : 0} row(s) from image.`, 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to scan image.', 'error');
    } finally {
      setIsScanning(false);
    }
  };

  const handleAppendScannedToForm = () => {
    const targetForm = forms.find((f) => f.id === scanTargetFormId);
    if (!targetForm) {
      onToast('Select a destination form first.', 'warning');
      return;
    }
    if (scanRows.length === 0) {
      onToast('No extracted rows to append.', 'warning');
      return;
    }

    const mapped = scanRows.map((row) => {
      const obj: Record<string, string> = {};
      targetForm.fields.forEach((field, idx) => {
        const matchedHeaderIdx = scanHeaders.findIndex(
          (h) =>
            h.toLowerCase().includes(field.label.toLowerCase()) ||
            field.label.toLowerCase().includes(h.toLowerCase())
        );
        if (matchedHeaderIdx >= 0) {
          obj[field.id] = row[matchedHeaderIdx] ?? '';
        } else if (row[idx] !== undefined) {
          obj[field.id] = row[idx];
        } else {
          obj[field.id] = '';
        }
      });
      return obj;
    });

    onAppendScannedRows(targetForm.id, mapped);
    onToast(`Appended ${mapped.length} scanned row(s) into "${targetForm.title}".`, 'success');
    setScanRows([]);
    setScanHeaders([]);
    setScanMeta(null);
  };

  // === Maps Grounding & Pin Handlers ===
  const handleMapsSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!mapQuery.trim()) return;
    setMapSearching(true);
    setMapResultText('');
    setGroundedPlaces([]);
    try {
      let coords: { lat?: number; lng?: number } = {};
      if (navigator.geolocation) {
        coords = await new Promise((resolve) => {
          navigator.geolocation.getCurrentPosition(
            (pos) => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
            () => resolve({}),
            { timeout: 3000 }
          );
        });
      }

      const res = await fetch('/api/gemini/maps-search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query: mapQuery.trim(),
          lat: coords.lat,
          lng: coords.lng,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Maps search failed.');
      setMapResultText(data.text || '');
      setGroundedPlaces(Array.isArray(data.places) ? data.places : []);
      onToast('Retrieved live Google Maps location details.', 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to search venue.', 'error');
    } finally {
      setMapSearching(false);
    }
  };

  const handleAttachGroundedPlace = (place: GroundedPlace) => {
    const targetId = mapTargetFormId || forms[0]?.id;
    if (!targetId) {
      onToast('Create a form first before attaching a venue.', 'warning');
      return;
    }
    onAttachVenueToForm(targetId, place.title, place.uri, place.lat && place.lng ? { lat: place.lat, lng: place.lng } : undefined);
    onClearAttachVenueFormId();
    onToast(`Attached "${place.title}" directions to form & announcement post.`, 'success');
  };

  const handleAttachPinnedCoord = () => {
    if (!pinnedCoord) return;
    const targetId = mapTargetFormId || forms[0]?.id;
    if (!targetId) {
      onToast('Create a form first before attaching a venue.', 'warning');
      return;
    }
    const label = customVenueName.trim() || `Pinned Venue (${pinnedCoord.lat.toFixed(4)}, ${pinnedCoord.lng.toFixed(4)})`;
    const url = `https://www.google.com/maps/search/?api=1&query=${pinnedCoord.lat},${pinnedCoord.lng}`;
    onAttachVenueToForm(targetId, label, url, pinnedCoord);
    onClearAttachVenueFormId();
    onToast(`Pinned "${label}" to form & announcement post.`, 'success');
  };

  // === Contacts & Chat Handlers ===
  const filteredContacts = contacts.filter((c) => {
    if (contactCategory !== 'All' && c.category !== contactCategory) return false;
    if (contactSearch.trim()) {
      const q = contactSearch.toLowerCase();
      return (
        c.name.toLowerCase().includes(q) ||
        c.role.toLowerCase().includes(q) ||
        c.email.toLowerCase().includes(q) ||
        c.whatsapp.toLowerCase().includes(q)
      );
    }
    return true;
  });

  const handleSaveContact = (e: React.FormEvent) => {
    e.preventDefault();
    if (!contactDraft.name.trim() || !contactDraft.role.trim()) {
      onToast('Name and role are required.', 'warning');
      return;
    }
    if (editingContact) {
      onUpdateContact({ ...editingContact, ...contactDraft });
      onToast(`Updated ${contactDraft.name}.`, 'success');
    } else {
      onAddContact({ id: `cnt-${Date.now()}`, ...contactDraft });
      onToast(`Added ${contactDraft.name} to directory.`, 'success');
    }
    setContactFormOpen(false);
    setEditingContact(null);
  };

  const handleImportGoogleContacts = async () => {
    const token = getWorkspaceAccessToken();
    if (!token) {
      onRequestGoogleSignIn();
      onToast('Sign in with Google Workspace to import contacts.', 'warning');
      return;
    }
    setImportingContacts(true);
    try {
      const fetched = await importGoogleWorkspaceContacts(token);
      if (fetched.length === 0) {
        onToast('No contacts returned from Google People API.', 'info');
      } else {
        onMergeContacts(fetched);
        onToast(`Imported ${fetched.length} contact(s) from Google Contacts.`, 'success');
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Contact import failed.', 'error');
    } finally {
      setImportingContacts(false);
    }
  };

  const handleLoadChatSpaces = async () => {
    const token = getWorkspaceAccessToken();
    if (!token) {
      onRequestGoogleSignIn();
      onToast('Sign in with Google Workspace to load Google Chat spaces.', 'warning');
      return;
    }
    setLoadingSpaces(true);
    setChatError('');
    try {
      const spaces = await listGoogleChatSpaces(token);
      setChatSpaces(spaces);
      if (spaces.length > 0) {
        setSelectedSpace(spaces[0].name);
      } else {
        setChatError('No Google Chat spaces found for this account.');
      }
    } catch (err) {
      setChatError(err instanceof Error ? err.message : 'Unable to load Google Chat spaces.');
    } finally {
      setLoadingSpaces(false);
    }
  };

  const executeChatDispatch = async () => {
    setConfirmChatSend(false);
    const token = getWorkspaceAccessToken();
    if (!token || !selectedSpace || !chatMessage.trim()) return;
    try {
      await sendGoogleChatMessage(selectedSpace, chatMessage.trim(), token);
      onToast('Dispatched announcement to Google Chat space.', 'success');
      setChatMessage('');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Chat dispatch failed.';
      setChatError(msg);
      onToast(msg, 'error');
    }
  };

  const selectedDispatchForm = forms.find((f) => f.id === dispatchFormId) || forms[0] || null;
  const quickDispatchText = selectedDispatchForm
    ? formatAnnouncementPost(selectedDispatchForm, 'friendly', settings, window.location.origin)
    : `Hello from ${settings.departmentName}`;

  // === Notes Handlers ===
  const handleAddNoteSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!noteTitle.trim() && !noteContent.trim()) {
      onToast('Enter a note title or content.', 'warning');
      return;
    }
    const items = noteCheckDraft
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((text, idx) => ({ id: `ck-${Date.now()}-${idx}`, text, done: false }));

    onAddNote({
      id: `note-${Date.now()}`,
      title: noteTitle.trim() || 'Quick Admin Note',
      content: noteContent.trim(),
      color: noteColor,
      pinned: false,
      dueDate: noteDueDate || undefined,
      checklist: items,
      updatedAt: new Date().toISOString(),
    });
    setNoteTitle('');
    setNoteContent('');
    setNoteCheckDraft('');
    setNoteDueDate('');
    onToast('Saved departmental note.', 'success');
  };

  const toggleNoteDictation = () => {
    if (noteDictating) {
      noteDictationRef.current?.stop();
      setNoteDictating(false);
      return;
    }
    setNoteDictating(true);
    noteDictationRef.current = startSpeechDictation(
      settings.voiceLanguage,
      (txt) => setNoteContent(txt),
      (err) => {
        setNoteDictating(false);
        onToast(err, 'warning');
      },
      () => setNoteDictating(false)
    );
  };

  const executeNotesDriveBackup = async () => {
    setConfirmNotesBackup(false);
    const token = getWorkspaceAccessToken();
    if (!token) {
      onRequestGoogleSignIn();
      onToast('Sign in with Google Workspace to back up notes to Google Drive.', 'warning');
      return;
    }
    try {
      const blob = new Blob([JSON.stringify(notes, null, 2)], { type: 'application/json' });
      const fileName = `deptos_notes_${new Date().toISOString().slice(0, 10)}.json`;
      await archiveBlobToGoogleDrive(
        fileName,
        'application/json',
        blob,
        `${settings.departmentName} — DeptOS Notes`,
        token
      );
      onToast(`Backed up ${notes.length} note(s) to Google Drive.`, 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Drive backup failed.', 'error');
    }
  };

  return (
    <div className="space-y-6">
      {/* Sub-navigation Hub */}
      <section className="rounded-2xl bg-white border border-slate-200 p-4 sm:p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h1 className="text-lg sm:text-xl font-bold text-slate-900">Integrated Smart Tools Hub</h1>
            <p className="text-xs text-slate-500">
              Vision sheet scanner, campus venue maps, faculty/CR dispatch, and pinned admin notes
            </p>
          </div>
          <div
            role="tablist"
            aria-label="Smart tools modules"
            className="inline-flex flex-wrap items-center gap-1 p-1 rounded-xl bg-slate-100"
          >
            {[
              { id: 'scanner', label: 'Sheet Scanner', icon: ScanLine },
              { id: 'maps', label: 'Campus Maps', icon: MapPin },
              { id: 'contacts', label: 'Contacts & Chat', icon: Users },
              { id: 'notes', label: 'Quick Notes', icon: StickyNote },
            ].map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={activeSubTab === item.id}
                  onClick={() => onChangeSubTab(item.id as ToolSubTab)}
                  className={`min-h-[38px] px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                    activeSubTab === item.id
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {item.label}
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {/* === MODULE 1: IMAGE-TO-SHEET SCANNER === */}
      {activeSubTab === 'scanner' && (
        <section className="rounded-2xl bg-white border border-slate-200 p-5 sm:p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-slate-900">Image-to-Sheet Scanner</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Upload or capture a handwritten attendance sheet, printed roster, or ID card to extract structured rows with Gemini Vision.
              </p>
            </div>
            <select
              aria-label="Target form for scanned rows"
              value={scanTargetFormId}
              onChange={(e) => setScanTargetFormId(e.target.value)}
              className="min-h-[42px] rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs font-semibold text-slate-800"
            >
              {forms.map((f) => (
                <option key={f.id} value={f.id}>
                  Destination: {f.title}
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <div className="lg:col-span-5 space-y-3">
              <label
                htmlFor="scanner-file-input"
                className="flex flex-col items-center justify-center rounded-2xl border-2 border-dashed border-slate-200 hover:border-[var(--dept-accent)] bg-slate-50/60 p-6 text-center cursor-pointer transition-colors min-h-[210px]"
              >
                {scanPreviewUrl ? (
                  <img
                    src={scanPreviewUrl}
                    alt="Uploaded document preview"
                    className="max-h-52 rounded-xl object-contain"
                  />
                ) : (
                  <>
                    <div className="w-12 h-12 rounded-2xl bg-[var(--brand-soft-bg)] text-[var(--brand-text-on-soft)] flex items-center justify-center mb-3">
                      <Camera className="w-6 h-6" />
                    </div>
                    <p className="text-sm font-semibold text-slate-800">Upload or Capture Sheet Photo</p>
                    <p className="text-xs text-slate-500 mt-1">PNG, JPG, or camera capture</p>
                  </>
                )}
                <input
                  id="scanner-file-input"
                  type="file"
                  accept="image/*"
                  capture="environment"
                  onChange={handleScanFileChange}
                  className="hidden"
                />
              </label>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleAnalyzeImage}
                  disabled={isScanning || !scanPreviewUrl}
                  className="flex-1 min-h-[44px] px-4 py-2 rounded-xl bg-[var(--dept-accent)] hover:bg-[var(--dept-accent-hover)] disabled:opacity-50 text-white text-sm font-semibold inline-flex items-center justify-center gap-2"
                >
                  <Upload className="w-4 h-4" />
                  {isScanning ? 'Extracting Rows…' : 'Analyze Image with AI'}
                </button>
                {scanPreviewUrl && (
                  <button
                    type="button"
                    onClick={() => {
                      setScanPreviewUrl('');
                      setScanRows([]);
                      setScanHeaders([]);
                      setScanMeta(null);
                    }}
                    className="min-h-[44px] px-3.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600"
                  >
                    Clear
                  </button>
                )}
              </div>
            </div>

            <div className="lg:col-span-7 space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">Extracted Grid Preview</h3>
                  <p className="text-xs text-slate-500">
                    {scanMeta
                      ? `${scanMeta.documentType}${scanMeta.confidenceNote ? ` · ${scanMeta.confidenceNote}` : ''}`
                      : 'Review and edit extracted cells before appending to your form sheet'}
                  </p>
                </div>
                {scanRows.length > 0 && (
                  <button
                    type="button"
                    onClick={handleAppendScannedToForm}
                    className="min-h-[40px] px-4 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold whitespace-nowrap"
                  >
                    Append {scanRows.length} Row(s)
                  </button>
                )}
              </div>

              {scanRows.length === 0 ? (
                <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-8 text-center text-xs text-slate-500">
                  Upload an attendance roster or ID photo and click <strong>Analyze Image with AI</strong> to populate editable rows here.
                </div>
              ) : (
                <div className="overflow-x-auto rounded-xl border border-slate-200">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200">
                        {scanHeaders.map((h, i) => (
                          <th key={i} className="px-3 py-2 font-semibold text-slate-700 whitespace-nowrap">
                            {h}
                          </th>
                        ))}
                        <th className="px-2 py-2 w-10" />
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {scanRows.map((row, rIdx) => (
                        <tr key={rIdx}>
                          {scanHeaders.map((_, cIdx) => (
                            <td key={cIdx} className="p-1.5">
                              <input
                                type="text"
                                value={row[cIdx] ?? ''}
                                onChange={(e) => {
                                  const next = scanRows.map((r, ri) =>
                                    ri === rIdx
                                      ? r.map((cell, ci) => (ci === cIdx ? e.target.value : cell))
                                      : r
                                  );
                                  setScanRows(next);
                                }}
                                className="w-full min-w-[100px] rounded-lg border border-slate-200 px-2 py-1.5 text-xs text-slate-900"
                              />
                            </td>
                          ))}
                          <td className="p-1.5 text-center">
                            <button
                              type="button"
                              onClick={() => setScanRows((prev) => prev.filter((_, i) => i !== rIdx))}
                              aria-label={`Remove extracted row ${rIdx + 1}`}
                              className="p-1.5 text-red-600 hover:bg-red-50 rounded-lg"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </section>
      )}

      {/* === MODULE 2: CAMPUS & EVENT MAPS === */}
      {activeSubTab === 'maps' && (
        <section className="rounded-2xl bg-white border border-slate-200 p-5 sm:p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-slate-900">Campus &amp; Event Maps</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Search live venues via Google Maps Grounding, pin coordinates, and attach directions directly to departmental forms and posts.
              </p>
            </div>
            <select
              aria-label="Form to attach venue location"
              value={mapTargetFormId}
              onChange={(e) => setMapTargetFormId(e.target.value)}
              className="min-h-[42px] rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs font-semibold text-slate-800"
            >
              {forms.map((f) => (
                <option key={f.id} value={f.id}>
                  Attach to: {f.title}
                </option>
              ))}
            </select>
          </div>

          {/* Gemini Maps Grounding Search */}
          <form onSubmit={handleMapsSearch} className="flex flex-col sm:flex-row gap-2.5">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={mapQuery}
                onChange={(e) => setMapQuery(e.target.value)}
                placeholder="Search university campus, auditorium, lab, or trip venue…"
                aria-label="Search campus or event venue on Google Maps"
                className="w-full min-h-[44px] pl-10 pr-4 rounded-xl border border-slate-200 text-sm text-slate-900 focus:outline-none focus:border-[var(--dept-accent)]"
              />
            </div>
            <button
              type="submit"
              disabled={mapSearching || !mapQuery.trim()}
              className="min-h-[44px] px-5 py-2 rounded-xl bg-[var(--dept-accent)] hover:bg-[var(--dept-accent-hover)] disabled:opacity-50 text-white text-sm font-semibold whitespace-nowrap"
            >
              {mapSearching ? 'Searching Maps…' : 'Search Google Maps'}
            </button>
          </form>

          {/* Interactive Google Map Canvas (when VITE_GOOGLE_MAPS_API_KEY is configured) */}
          {MAPS_API_KEY ? (
            <div className="space-y-3">
              <div className="rounded-2xl overflow-hidden border border-slate-200 h-[340px]">
                <APIProvider apiKey={MAPS_API_KEY} language="en" region="US" libraries={['marker']}>
                  <GoogleMap
                    mapId="DEMO_MAP_ID"
                    defaultZoom={14}
                    defaultCenter={pinnedCoord || { lat: 33.6844, lng: 73.0479 }}
                    gestureHandling="greedy"
                    internalUsageAttributionIds={['gmp_mcp_codeassist_v1_aistudio']}
                    style={{ width: '100%', height: '100%' }}
                    onClick={(ev) => {
                      if (ev.detail.latLng) {
                        setPinnedCoord({ lat: ev.detail.latLng.lat, lng: ev.detail.latLng.lng });
                      }
                    }}
                  >
                    {pinnedCoord && (
                      <AdvancedMarker position={pinnedCoord} title={customVenueName || 'Pinned Event Venue'}>
                        <Pin
                          background={settings.accentColor || '#2563EB'}
                          borderColor={settings.accentColor || '#1D4ED8'}
                          glyphColor="#FFFFFF"
                        />
                      </AdvancedMarker>
                    )}
                  </GoogleMap>
                </APIProvider>
              </div>
              {pinnedCoord && (
                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 rounded-xl bg-slate-50 border border-slate-200 p-3">
                  <input
                    type="text"
                    value={customVenueName}
                    onChange={(e) => setCustomVenueName(e.target.value)}
                    placeholder="Label this pinned venue (e.g., CS Seminar Hall)"
                    className="flex-1 min-h-[40px] rounded-lg border border-slate-200 bg-white px-3 text-xs text-slate-900"
                  />
                  <span className="text-xs font-mono-tabular text-slate-600 self-center">
                    {pinnedCoord.lat.toFixed(5)}, {pinnedCoord.lng.toFixed(5)}
                  </span>
                  <button
                    type="button"
                    onClick={handleAttachPinnedCoord}
                    className="min-h-[40px] px-4 rounded-lg bg-[var(--dept-accent)] text-white text-xs font-semibold whitespace-nowrap"
                  >
                    Attach Pin to Form
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 text-xs text-slate-600 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <p>
                <strong>Gemini Google Maps Grounding</strong> is active for live campus venue search, venue details, and verified Google Maps directions links.
              </p>
            </div>
          )}

          {/* Grounded Results & Direct Google Maps Links */}
          {(mapResultText || groundedPlaces.length > 0) && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 pt-2">
              {mapResultText && (
                <div className="lg:col-span-7 rounded-xl border border-slate-200 bg-slate-50/50 p-4 text-xs text-slate-700 leading-relaxed whitespace-pre-line">
                  {mapResultText}
                </div>
              )}
              <div className={mapResultText ? 'lg:col-span-5 space-y-2.5' : 'lg:col-span-12 space-y-2.5'}>
                <h3 className="text-xs font-bold text-slate-900">Verified Google Maps Places</h3>
                {groundedPlaces.length === 0 ? (
                  <p className="text-xs text-slate-500">No direct map place links returned for this query.</p>
                ) : (
                  groundedPlaces.map((place, idx) => (
                    <div
                      key={idx}
                      className="rounded-xl border border-slate-200 bg-white p-3.5 space-y-2"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-slate-900">{place.title}</p>
                          <a
                            href={place.uri}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-xs text-blue-600 hover:underline inline-flex items-center gap-1 mt-0.5"
                          >
                            Open in Google Maps <ExternalLink className="w-3 h-3" />
                          </a>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleAttachGroundedPlace(place)}
                          className="min-h-[36px] px-3 rounded-lg bg-[var(--brand-soft-bg)] text-[var(--brand-text-on-soft)] border border-[var(--brand-border)] hover:opacity-90 text-xs font-semibold whitespace-nowrap shrink-0"
                        >
                          Attach to Form
                        </button>
                      </div>
                      {place.reviewSnippets && place.reviewSnippets.length > 0 && (
                        <p className="text-[11px] text-slate-500 italic">
                          &ldquo;{place.reviewSnippets[0]}&rdquo;
                        </p>
                      )}
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </section>
      )}

      {/* === MODULE 3: DEPARTMENT CONTACTS & GOOGLE CHAT DISPATCH === */}
      {activeSubTab === 'contacts' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Directory */}
          <section className="lg:col-span-8 rounded-2xl bg-white border border-slate-200 p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-bold text-slate-900">Faculty &amp; CR Directory</h2>
                <p className="text-xs text-slate-500">
                  One-tap WhatsApp, Email, and Google Chat outreach for form links and reports
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleImportGoogleContacts}
                  disabled={importingContacts}
                  className="min-h-[40px] px-3 py-1.5 rounded-xl border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-700 whitespace-nowrap"
                >
                  {importingContacts ? 'Syncing…' : 'Sync Google Contacts'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEditingContact(null);
                    setContactDraft({
                      name: '',
                      role: '',
                      category: 'Class Rep (CR)',
                      semester: '',
                      section: '',
                      whatsapp: '',
                      email: '',
                      chatHandle: '',
                    });
                    setContactFormOpen(true);
                  }}
                  className="min-h-[40px] px-3.5 py-1.5 rounded-xl bg-[var(--dept-accent)] text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  <Plus className="w-4 h-4" />
                  Add Contact
                </button>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row gap-2.5">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={contactSearch}
                  onChange={(e) => setContactSearch(e.target.value)}
                  placeholder="Search faculty, CRs, committees…"
                  aria-label="Search department contacts"
                  className="w-full min-h-[40px] pl-9 pr-3 rounded-xl border border-slate-200 text-xs text-slate-900"
                />
              </div>
              <div className="flex items-center gap-1 overflow-x-auto p-1 rounded-xl bg-slate-100">
                {(['All', 'Faculty', 'Class Rep (CR)', 'Student Committee', 'Admin Staff'] as const).map(
                  (cat) => (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => setContactCategory(cat)}
                      className={`min-h-[34px] px-2.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors ${
                        contactCategory === cat
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {cat}
                    </button>
                  )
                )}
              </div>
            </div>

            <div className="flex items-center gap-2 text-xs bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5">
              <span className="font-semibold text-slate-700 shrink-0">Quick Share Form:</span>
              <select
                aria-label="Form to attach to WhatsApp or email dispatch"
                value={dispatchFormId}
                onChange={(e) => setDispatchFormId(e.target.value)}
                className="flex-1 bg-transparent font-medium text-slate-900 focus:outline-none"
              >
                {forms.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.title}
                  </option>
                ))}
              </select>
            </div>

            <div className="divide-y divide-slate-100">
              {filteredContacts.length === 0 ? (
                <p className="py-8 text-center text-xs text-slate-500">No contacts match your search.</p>
              ) : (
                filteredContacts.map((c) => {
                  const cleanPhone = c.whatsapp.replace(/[^\d]/g, '');
                  const waHref = cleanPhone
                    ? `https://wa.me/${cleanPhone}?text=${encodeURIComponent(quickDispatchText)}`
                    : `https://wa.me/?text=${encodeURIComponent(quickDispatchText)}`;
                  const mailHref = `mailto:${encodeURIComponent(c.email)}?subject=${encodeURIComponent(
                    selectedDispatchForm?.title || settings.departmentName
                  )}&body=${encodeURIComponent(quickDispatchText)}`;
                  return (
                    <div
                      key={c.id}
                      className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-slate-900">{c.name}</p>
                        <p className="text-xs text-slate-500">
                          {c.role} · {c.category}
                          {c.semester ? ` · ${c.semester} ${c.section || ''}` : ''}
                        </p>
                        <p className="text-[11px] font-mono-tabular text-slate-500 mt-0.5">
                          {c.whatsapp || 'No phone'} · {c.email || 'No email'}
                        </p>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <a
                          href={waHref}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="min-h-[38px] px-3 rounded-lg bg-[var(--brand-soft-bg)] text-[var(--brand-text-on-soft)] border border-[var(--brand-border)] hover:opacity-90 text-xs font-semibold inline-flex items-center gap-1"
                        >
                          <MessageSquare className="w-3.5 h-3.5" />
                          WhatsApp
                        </a>
                        {c.email && (
                          <a
                            href={mailHref}
                            className="min-h-[38px] px-3 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1"
                          >
                            <Mail className="w-3.5 h-3.5" />
                            Email
                          </a>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setEditingContact(c);
                            setContactDraft({
                              name: c.name,
                              role: c.role,
                              category: c.category,
                              semester: c.semester || '',
                              section: c.section || '',
                              whatsapp: c.whatsapp,
                              email: c.email,
                              chatHandle: c.chatHandle || '',
                            });
                            setContactFormOpen(true);
                          }}
                          className="min-h-[38px] px-2.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-600 hover:bg-slate-50"
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => onDeleteContact(c.id)}
                          aria-label={`Delete contact ${c.name}`}
                          className="min-h-[38px] min-w-[38px] inline-flex items-center justify-center rounded-lg text-red-600 hover:bg-red-50"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </section>

          {/* Google Chat Dispatch Panel */}
          <section className="lg:col-span-4 rounded-2xl bg-white border border-slate-200 p-5 space-y-4">
            <div>
              <h2 className="text-base font-bold text-slate-900">Google Chat Dispatch</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                For Google Workspace Business/Education accounts. Personal Gmail users should use the one-tap WhatsApp &amp; Email buttons in the directory.
              </p>
            </div>

            <button
              type="button"
              onClick={handleLoadChatSpaces}
              disabled={loadingSpaces}
              className="w-full min-h-[42px] px-4 rounded-xl border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-800"
            >
              {loadingSpaces ? 'Loading Chat Spaces…' : 'Load Google Chat Spaces'}
            </button>

            {chatError && (
              <div className="rounded-xl bg-amber-50 border border-amber-200 p-3 text-xs text-amber-900 space-y-1.5">
                <p>{chatError}</p>
                <a
                  href={CHAT_CONSOLE_CONFIG_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-semibold underline"
                >
                  Open Google Cloud Chat Configuration <ExternalLink className="w-3 h-3" />
                </a>
              </div>
            )}

            {chatSpaces.length > 0 && (
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Target Space</label>
                <select
                  value={selectedSpace}
                  onChange={(e) => setSelectedSpace(e.target.value)}
                  className="w-full min-h-[42px] rounded-xl border border-slate-200 bg-white px-3 text-xs text-slate-900"
                >
                  {chatSpaces.map((sp) => (
                    <option key={sp.name} value={sp.name}>
                      {sp.displayName || sp.name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label htmlFor="chat-dispatch-msg" className="text-xs font-semibold text-slate-700">
                  Message Content
                </label>
                {selectedDispatchForm && (
                  <button
                    type="button"
                    onClick={() =>
                      setChatMessage(
                        `${selectedDispatchForm.title}\nRegister: ${
                          selectedDispatchForm.googleFormUrl ||
                          buildShareableFormUrl(selectedDispatchForm.id, window.location.origin)
                        }`
                      )
                    }
                    className="text-[11px] font-semibold text-[var(--dept-accent)] hover:underline"
                  >
                    Insert Form Link
                  </button>
                )}
              </div>
              <textarea
                id="chat-dispatch-msg"
                rows={4}
                value={chatMessage}
                onChange={(e) => setChatMessage(e.target.value)}
                placeholder="Write a departmental announcement for Google Chat…"
                className="w-full rounded-xl border border-slate-200 p-3 text-xs text-slate-900"
              />
              <button
                type="button"
                onClick={() => setConfirmChatSend(true)}
                disabled={!selectedSpace || !chatMessage.trim()}
                className="w-full min-h-[42px] px-4 rounded-xl bg-[var(--dept-accent)] hover:bg-[var(--dept-accent-hover)] disabled:opacity-40 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5"
              >
                <Send className="w-3.5 h-3.5" />
                Send to Google Chat
              </button>
            </div>
          </section>
        </div>
      )}

      {/* === MODULE 4: DEPARTMENTAL QUICK NOTES === */}
      {activeSubTab === 'notes' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Create Note Card */}
          <form
            onSubmit={handleAddNoteSubmit}
            className="lg:col-span-4 rounded-2xl bg-white border border-slate-200 p-5 space-y-3.5"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-slate-900">New Admin Note</h2>
              <button
                type="button"
                onClick={toggleNoteDictation}
                aria-label="Voice dictate note"
                className={`min-h-[38px] px-3 rounded-xl border text-xs font-semibold inline-flex items-center gap-1.5 ${
                  noteDictating
                    ? 'bg-red-50 border-red-200 text-red-700'
                    : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                }`}
              >
                {noteDictating ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
                {noteDictating ? 'Stop' : 'Dictate'}
              </button>
            </div>

            <input
              type="text"
              value={noteTitle}
              onChange={(e) => setNoteTitle(e.target.value)}
              placeholder="Note title (e.g., Lab Audit Deadlines)"
              aria-label="Note title"
              className="w-full min-h-[42px] rounded-xl border border-slate-200 px-3.5 text-sm font-medium text-slate-900"
            />

            <textarea
              rows={3}
              value={noteContent}
              onChange={(e) => setNoteContent(e.target.value)}
              placeholder="Meeting minutes, reminders, or voice-dictated notes…"
              aria-label="Note content"
              className="w-full rounded-xl border border-slate-200 p-3 text-xs text-slate-800"
            />

            <textarea
              rows={2}
              value={noteCheckDraft}
              onChange={(e) => setNoteCheckDraft(e.target.value)}
              placeholder="Checklist items (one per line, optional)"
              aria-label="Checklist items"
              className="w-full rounded-xl border border-slate-200 p-3 text-xs text-slate-800"
            />

            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                {(['white', 'sage', 'amber', 'sky', 'rose'] as NoteColor[]).map((c) => (
                  <button
                    key={c}
                    type="button"
                    aria-label={`Set note color ${c}`}
                    onClick={() => setNoteColor(c)}
                    className={`w-7 h-7 rounded-full border-2 flex items-center justify-center ${
                      NOTE_BG_MAP[c]
                    } ${noteColor === c ? 'ring-2 ring-slate-900 ring-offset-1' : ''}`}
                  >
                    {noteColor === c && <Check className="w-3 h-3 text-slate-800" />}
                  </button>
                ))}
              </div>
              <input
                type="date"
                value={noteDueDate}
                aria-label="Note due date"
                onChange={(e) => setNoteDueDate(e.target.value)}
                className="min-h-[38px] rounded-lg border border-slate-200 px-2 text-xs text-slate-700"
              />
            </div>

            <button
              type="submit"
              className="w-full min-h-[44px] rounded-xl bg-[var(--dept-accent)] hover:bg-[var(--dept-accent-hover)] text-white text-sm font-semibold"
            >
              Add Note
            </button>

            <button
              type="button"
              onClick={() => setConfirmNotesBackup(true)}
              className="w-full min-h-[40px] rounded-xl border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center justify-center gap-1.5"
            >
              <CloudUpload className="w-3.5 h-3.5" />
              Backup Notes to Google Drive
            </button>
          </form>

          {/* Notes Grid */}
          <div className="lg:col-span-8 grid grid-cols-1 sm:grid-cols-2 gap-4">
            {notes.length === 0 ? (
              <div className="sm:col-span-2 rounded-2xl bg-white border border-slate-200 p-10 text-center text-xs text-slate-500">
                No departmental notes yet. Add meeting minutes or checklists on the left.
              </div>
            ) : (
              [...notes]
                .sort((a, b) => Number(b.pinned) - Number(a.pinned))
                .map((note) => (
                  <article
                    key={note.id}
                    className={`rounded-2xl border p-4 space-y-3 ${NOTE_BG_MAP[note.color]}`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <h3 className="text-sm font-bold text-slate-900">{note.title}</h3>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => onUpdateNote({ ...note, pinned: !note.pinned })}
                          aria-label={note.pinned ? `Unpin ${note.title}` : `Pin ${note.title}`}
                          className={`min-h-[34px] min-w-[34px] flex items-center justify-center rounded-lg ${
                            note.pinned
                              ? 'bg-slate-900 text-white'
                              : 'text-slate-500 hover:bg-white/70'
                          }`}
                        >
                          <PinIcon className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onDeleteNote(note.id)}
                          aria-label={`Delete note ${note.title}`}
                          className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded-lg text-red-600 hover:bg-white/70"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {note.content && (
                      <p className="text-xs text-slate-700 leading-relaxed whitespace-pre-line">
                        {note.content}
                      </p>
                    )}

                    {note.checklist.length > 0 && (
                      <ul className="space-y-1.5 pt-1">
                        {note.checklist.map((item) => (
                          <li key={item.id}>
                            <button
                              type="button"
                              onClick={() =>
                                onUpdateNote({
                                  ...note,
                                  checklist: note.checklist.map((c) =>
                                    c.id === item.id ? { ...c, done: !c.done } : c
                                  ),
                                })
                              }
                              className="flex items-start gap-2 text-left text-xs text-slate-800 w-full"
                            >
                              {item.done ? (
                                <CheckSquare className="w-4 h-4 text-[var(--dept-accent)] shrink-0 mt-0.5" />
                              ) : (
                                <Square className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
                              )}
                              <span className={item.done ? 'line-through text-slate-400' : ''}>
                                {item.text}
                              </span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}

                    <p className="text-[11px] font-mono-tabular text-slate-500 pt-1">
                      {note.dueDate ? `Due ${note.dueDate} · ` : ''}
                      Updated {new Date(note.updatedAt).toLocaleDateString()}
                    </p>
                  </article>
                ))
            )}
          </div>
        </div>
      )}

      {/* Contact Add/Edit Modal */}
      {contactFormOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/45 p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="contact-modal-title"
        >
          <form
            onSubmit={handleSaveContact}
            className="w-full sm:max-w-md rounded-t-3xl sm:rounded-2xl bg-white border border-slate-200 p-6 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h3 id="contact-modal-title" className="text-base font-bold text-slate-900">
                {editingContact ? 'Edit Contact' : 'Add Department Contact'}
              </h3>
              <button
                type="button"
                onClick={() => setContactFormOpen(false)}
                aria-label="Close contact dialog"
                className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3">
              <input
                type="text"
                required
                value={contactDraft.name}
                onChange={(e) => setContactDraft((d) => ({ ...d, name: e.target.value }))}
                placeholder="Full Name"
                className="w-full min-h-[42px] rounded-xl border border-slate-200 px-3 text-sm"
              />
              <input
                type="text"
                required
                value={contactDraft.role}
                onChange={(e) => setContactDraft((d) => ({ ...d, role: e.target.value }))}
                placeholder="Role (e.g., Class Rep BSCS 6A)"
                className="w-full min-h-[42px] rounded-xl border border-slate-200 px-3 text-sm"
              />
              <select
                value={contactDraft.category}
                onChange={(e) =>
                  setContactDraft((d) => ({ ...d, category: e.target.value as ContactCategory }))
                }
                className="w-full min-h-[42px] rounded-xl border border-slate-200 bg-white px-3 text-sm"
              >
                <option value="Faculty">Faculty</option>
                <option value="Class Rep (CR)">Class Rep (CR)</option>
                <option value="Student Committee">Student Committee</option>
                <option value="Admin Staff">Admin Staff</option>
              </select>
              <div className="grid grid-cols-2 gap-2.5">
                <input
                  type="text"
                  value={contactDraft.whatsapp}
                  onChange={(e) => setContactDraft((d) => ({ ...d, whatsapp: e.target.value }))}
                  placeholder="WhatsApp (+92...)"
                  className="w-full min-h-[42px] rounded-xl border border-slate-200 px-3 text-sm"
                />
                <input
                  type="email"
                  value={contactDraft.email}
                  onChange={(e) => setContactDraft((d) => ({ ...d, email: e.target.value }))}
                  placeholder="Email address"
                  className="w-full min-h-[42px] rounded-xl border border-slate-200 px-3 text-sm"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setContactFormOpen(false)}
                className="min-h-[42px] px-4 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="min-h-[42px] px-5 rounded-xl bg-[var(--dept-accent)] text-white text-xs font-semibold"
              >
                Save Contact
              </button>
            </div>
          </form>
        </div>
      )}

      <ConfirmDialog
        open={confirmChatSend}
        title="Send Announcement to Google Chat?"
        description="This will post your message to the selected Google Workspace Chat space on your behalf."
        confirmLabel="Send Message"
        onConfirm={executeChatDispatch}
        onCancel={() => setConfirmChatSend(false)}
      />

      <ConfirmDialog
        open={confirmNotesBackup}
        title="Backup Notes to Google Drive?"
        description={`This will upload ${notes.length} departmental note(s) as a JSON archive to your Google Drive folder.`}
        confirmLabel="Upload Backup"
        onConfirm={executeNotesDriveBackup}
        onCancel={() => setConfirmNotesBackup(false)}
      />
    </div>
  );
};
