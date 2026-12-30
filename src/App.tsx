import { useEffect, useRef, useState } from 'react';
import { CircleMarker, MapContainer, Popup, TileLayer, useMap, useMapEvents } from 'react-leaflet';
import 'leaflet/dist/leaflet.css';
import './App.css';
import { isSupabaseConfigured, reportApi } from './supabaseClient';

type MapPosition = [number, number];
type Report = {
  id: string;
  authorId: string;
  falseFlaggedBy: string[];
  line: string;
  direction: string;
  location: string;
  time: string;
  confirmations: number;
  expiresAt: number;
  position: MapPosition;
};
type MappedReport = Report;
type BusStop = { id: number; lat: number; lon: number; name: string; ref?: string; stopNumber?: string; routes?: string };
type BusStopStatus = 'off' | 'zoom' | 'need-location' | 'loading' | 'ready' | 'cached' | 'empty' | 'error';
type OverpassElement = { type: string; id: number; lat?: number; lon?: number; tags?: Record<string, string> };

const DEFAULT_CENTER: MapPosition = [32.08, 34.78];
const REPORT_LIFETIME_MS = 30 * 60 * 1000;
const BUS_STOP_MIN_ZOOM = 14;
const OVERPASS_ENDPOINT = 'https://overpass.private.coffee/api/interpreter';
const BUS_STOP_CACHE_PREFIX = 'ravpekeach:bus-stops:v1:';
const BUS_STOP_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const BUG_REPORT_EMAIL = 'davidranenkaplan@gmail.com';
const BUG_REPORT_WHATSAPP = '972539679993';
const busStopCache = new Map<string, { stops: BusStop[]; savedAt: number }>();

function getAnonymousDeviceId() {
  try {
    const key = 'ravpekeach:anonymous-device-id';
    const existing = window.localStorage.getItem(key);
    if (existing) return existing;
    const created = typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : 'device-' + Date.now() + '-' + Math.random().toString(36).slice(2);
    window.localStorage.setItem(key, created);
    return created;
  } catch {
    return 'device-' + Math.random().toString(36).slice(2);
  }
}

function InspectorLogo({ className = '' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="כובע פקח וסיכת מפה">
      <path d="M10 40.5L48 37L56 42V55L17 59L10 53V40.5Z" fill="#DCEAF1" stroke="#9BB7C8" strokeWidth="2" strokeLinejoin="round"/>
      <path d="M17 40L21 58M40 38L44 56" stroke="#A9C1CE" strokeWidth="1.7"/>
      <path d="M12 34C13.4 22.6 21.1 15 31.7 15C42.4 15 50 22.5 51.5 34L55 37.4C55.8 38.2 55.2 39.5 54.1 39.7L31.9 42.3L9.7 40C8.5 39.9 8 38.4 9 37.6L12 34Z" fill="#173B56" stroke="#102A40" strokeWidth="2" strokeLinejoin="round"/>
      <path d="M15 33.5C17.1 24.7 23.3 19.5 31.7 19.5C40 19.5 46.2 24.7 48.4 33.5L31.7 35.5L15 33.5Z" fill="#285D7D"/>
      <path d="M28.3 25.2L31.7 22.8L35.1 25.2V30.1L31.7 32.8L28.3 30.1V25.2Z" fill="#F3C86A" stroke="#FFE4A0" strokeWidth="1.3"/>
      <path d="M43.1 34.5C43.1 30.9 46 28 49.6 28C53.2 28 56.1 30.9 56.1 34.5C56.1 39.2 49.6 46.1 49.6 46.1C49.6 46.1 43.1 39.2 43.1 34.5Z" fill="#E66A59" stroke="#FFF" strokeWidth="2" strokeLinejoin="round"/>
      <circle cx="49.6" cy="34.5" r="2.2" fill="#FFF8F2"/>
    </svg>
  );
}

function MapPicker({
  position,
  onPick,
}: {
  position: MapPosition | null;
  onPick: (position: MapPosition) => void;
}) {
  useMapEvents({
    click(event) {
      onPick([event.latlng.lat, event.latlng.lng]);
    },
  });

  return position ? (
    <CircleMarker
      center={position}
      radius={10}
      pathOptions={{ color: '#ffffff', weight: 3, fillColor: '#1674d1', fillOpacity: 1 }}
    >
      <Popup>המיקום שבחרת לדיווח</Popup>
    </CircleMarker>
  ) : null;
}


function BusStopsLayer({
  enabled,
  mode,
  position,
  onStops,
  onStatus,
  onError,
  retryToken,
}: {
  enabled: boolean;
  mode: 'nearby' | 'manual';
  position: MapPosition | null;
  onStops: (stops: BusStop[]) => void;
  onStatus: (status: BusStopStatus) => void;
  onError: (message: string) => void;
  retryToken: number;
}) {
  const map = useMap();
  const lastRetryToken = useRef(retryToken);

  useEffect(() => {
    let debounceId = 0;
    let active = true;
    let controller: AbortController | undefined;

    const loadStops = async () => {
      const forceReload = retryToken !== lastRetryToken.current;
      lastRetryToken.current = retryToken;
      controller?.abort();
      controller = undefined;

      if (!enabled) {
        onStops([]);
        onError('');
        onStatus('off');
        return;
      }
      if (mode === 'nearby' && !position) {
        onStops([]);
        onError('');
        onStatus('need-location');
        return;
      }
      if (mode === 'manual' && map.getZoom() < BUS_STOP_MIN_ZOOM) {
        onStops([]);
        onError('');
        onStatus('zoom');
        return;
      }

      let cacheKey = '';
      let query = '';
      if (mode === 'nearby' && position) {
        const latitude = Number(position[0].toFixed(4));
        const longitude = Number(position[1].toFixed(4));
        cacheKey = 'nearby-5km:' + latitude + ',' + longitude;
        query = '[out:json][timeout:10];node(around:5000,' + latitude + ',' + longitude + ')["highway"="bus_stop"];out body;';
      } else {
        const bounds = map.getBounds();
        const south = Math.floor(bounds.getSouth() * 100) / 100;
        const west = Math.floor(bounds.getWest() * 100) / 100;
        const north = Math.ceil(bounds.getNorth() * 100) / 100;
        const east = Math.ceil(bounds.getEast() * 100) / 100;
        const bbox = [south, west, north, east].map(value => value.toFixed(2)).join(',');
        cacheKey = 'map-area:' + bbox;
        query = '[out:json][timeout:10];node["highway"="bus_stop"](' + bbox + ');out body;';
      }

      let cached = busStopCache.get(cacheKey) ?? null;
      if (!cached) {
        try {
          const raw = window.localStorage.getItem(BUS_STOP_CACHE_PREFIX + cacheKey);
          if (raw) {
            const parsed = JSON.parse(raw) as { savedAt?: number; stops?: BusStop[] };
            if (typeof parsed.savedAt === 'number' && Array.isArray(parsed.stops)) {
              cached = { savedAt: parsed.savedAt, stops: parsed.stops };
              busStopCache.set(cacheKey, cached);
            }
          }
        } catch {
          // Ignore unavailable or invalid browser storage and continue with the live request.
        }
      }

      if (cached) onStops(cached.stops);
      else onStops([]);

      if (cached && Date.now() - cached.savedAt < BUS_STOP_CACHE_TTL_MS && !forceReload) {
        onError('');
        onStatus(cached.stops.length ? 'cached' : 'empty');
        return;
      }

      const request = new AbortController();
      controller = request;
      let timedOut = false;
      const timeoutId = window.setTimeout(() => {
        timedOut = true;
        request.abort();
      }, 12_000);
      onStatus('loading');
      onError('');

      try {
        const params = new URLSearchParams({ data: query });
        const response = await fetch(OVERPASS_ENDPOINT + '?' + params.toString(), {
          method: 'GET',
          signal: request.signal,
        });
        if (!response.ok) throw new Error('Overpass returned ' + response.status);
        const result = await response.json() as { elements?: OverpassElement[] };
        const stops = (result.elements ?? [])
          .filter(element => element.type === 'node' && typeof element.lat === 'number' && typeof element.lon === 'number')
          .map(element => ({
            id: element.id,
            lat: element.lat as number,
            lon: element.lon as number,
            name: element.tags?.name || element.tags?.local_ref || 'תחנת אוטובוס',
            ref: element.tags?.ref,
            stopNumber: element.tags?.['gtfs:stop_code:IL-MOT'] || element.tags?.ref,
            routes: element.tags?.route_ref,
          }));
        const cacheEntry = { stops, savedAt: Date.now() };
        busStopCache.set(cacheKey, cacheEntry);
        try {
          window.localStorage.setItem(BUS_STOP_CACHE_PREFIX + cacheKey, JSON.stringify(cacheEntry));
        } catch {
          // Storage may be full or disabled; the in-memory cache still protects this session.
        }
        if (active && !request.signal.aborted) {
          onStops(stops);
          onError('');
          onStatus(stops.length ? 'ready' : 'empty');
        }
      } catch (error) {
        if (active && (!request.signal.aborted || timedOut) && cached) {
          onStops(cached.stops);
          onError(timedOut ? 'השרת התעכב' : error instanceof Error ? error.message : 'שגיאת רשת');
          onStatus(cached.stops.length ? 'cached' : 'empty');
        } else if (active && (!request.signal.aborted || timedOut)) {
          onError(timedOut ? 'השרת התעכב' : error instanceof Error ? error.message : 'שגיאת רשת');
          onStatus('error');
        }
      } finally {
        window.clearTimeout(timeoutId);
      }
    };

    const scheduleLoad = () => {
      if (mode !== 'manual') return;
      window.clearTimeout(debounceId);
      debounceId = window.setTimeout(() => void loadStops(), 650);
    };

    void loadStops();
    map.on('moveend', scheduleLoad);
    return () => {
      active = false;
      window.clearTimeout(debounceId);
      controller?.abort();
      map.off('moveend', scheduleLoad);
    };
  }, [enabled, mode, position, map, onError, onStatus, onStops, retryToken]);

  return null;
}

function RecenterMap({ position }: { position: MapPosition | null }) {
  const map = useMap();
  useEffect(() => {
    if (position) map.flyTo(position, 15, { duration: 0.8 });
  }, [map, position]);
  return null;
}

function FitReports({ reports }: { reports: MappedReport[] }) {
  const map = useMap();

  useEffect(() => {
    if (reports.length === 1) {
      map.setView(reports[0].position, 14);
    } else if (reports.length > 1) {
      map.fitBounds(reports.map(report => report.position), { padding: [28, 28], maxZoom: 14 });
    }
  }, [map, reports]);

  return null;
}

function App() {
  const [view, setView] = useState<'list' | 'map'>('list');
  const [language, setLanguage] = useState<'he' | 'en'>(() => window.localStorage.getItem('ravpekeach:language') === 'en' ? 'en' : 'he');
  const [darkMode, setDarkMode] = useState(() => window.localStorage.getItem('ravpekeach:dark-mode') === 'true');
  const [accessibilityMode, setAccessibilityMode] = useState(() => window.localStorage.getItem('ravpekeach:accessibility-mode') === 'true');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [showAbout, setShowAbout] = useState(false);
  const t = (he: string, en: string) => language === 'en' ? en : he;
  const [search, setSearch] = useState('');
  const [reports, setReports] = useState<Report[]>([]);
  const [clientUserId] = useState(getAnonymousDeviceId);
  const [showBugReport, setShowBugReport] = useState(false);
  const [bugDescription, setBugDescription] = useState('');
  const [moderationNotice, setModerationNotice] = useState(() => { try { return window.localStorage.getItem('ravpekeach:moderation-notice:' + clientUserId) || ''; } catch { return ''; } });
  const [authorWarnings, setAuthorWarnings] = useState<Record<string, number>>(() => {
    try { const value = JSON.parse(window.localStorage.getItem('ravpekeach:author-warnings') || '{}'); return value && typeof value === 'object' ? value as Record<string, number> : {}; } catch { return {}; }
  });
  const [blockedUserIds, setBlockedUserIds] = useState<string[]>(() => {
    try { const value = JSON.parse(window.localStorage.getItem('ravpekeach:blocked-users') || '[]'); return Array.isArray(value) ? value.filter(item => typeof item === 'string') : []; } catch { return []; }
  });
  const [showReport, setShowReport] = useState(false);
  const [newLine, setNewLine] = useState('');
  const [newDirection, setNewDirection] = useState('');
  const [newLocation, setNewLocation] = useState('');
  const [mapPosition, setMapPosition] = useState<MapPosition | null>(null);
  const [showBusStops, setShowBusStops] = useState(true);
  const [stationMode, setStationMode] = useState<'nearby' | 'manual'>('nearby');
  const [stationSearch, setStationSearch] = useState('');
  const [userPosition, setUserPosition] = useState<MapPosition | null>(null);
  const [locationStatus, setLocationStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [busStops, setBusStops] = useState<BusStop[]>([]);
  const [busStopStatus, setBusStopStatus] = useState<BusStopStatus>('need-location');
  const [busStopError, setBusStopError] = useState('');
  const [busStopRetryToken, setBusStopRetryToken] = useState(0);

  useEffect(() => {
    const cleanup = window.setInterval(() => {
      setReports(current => current.filter(report => report.expiresAt > Date.now()));
    }, 30_000);
    return () => window.clearInterval(cleanup);
  }, []);

  useEffect(() => {
    if (!isSupabaseConfigured) return;
    let active = true;
    const refreshSharedReports = async () => {
      try {
        const latest = await reportApi.list();
        if (!active) return;
        setReports(latest.reports);
        setBlockedUserIds(latest.userStatus.blocked ? [clientUserId] : []);
        if (latest.userStatus.last_notice) setModerationNotice(latest.userStatus.last_notice);
      } catch (error) {
        if (active && reports.length === 0) setModerationNotice(error instanceof Error ? error.message : 'החיבור לשירות הדיווחים נכשל.');
      }
    };
    void refreshSharedReports();
    const timer = window.setInterval(() => { void refreshSharedReports(); }, 15_000);
    return () => { active = false; window.clearInterval(timer); };
  }, [clientUserId]);

  const filteredReports = reports.filter(report =>
    report.line.includes(search) ||
    report.location.includes(search) ||
    report.direction.includes(search)
  );
  const mappedReports = filteredReports;
  const matchingBusStops = busStops.filter(stop => {
    const term = stationSearch.trim().toLocaleLowerCase('he-IL');
    return !term || stop.name.toLocaleLowerCase('he-IL').includes(term) || (stop.stopNumber || stop.ref || '').toLocaleLowerCase('he-IL').includes(term) || (stop.routes || '').toLocaleLowerCase('he-IL').includes(term);
  });
  const bugMessage = 'דיווח תקלה באפליקציית רב פקח\n\n' + bugDescription.trim();
  const bugWhatsAppHref = 'https://wa.me/' + BUG_REPORT_WHATSAPP + '?text=' + encodeURIComponent(bugMessage);
  const bugEmailHref = 'mailto:' + BUG_REPORT_EMAIL + '?subject=' + encodeURIComponent('דיווח תקלה באפליקציית רב פקח') + '&body=' + encodeURIComponent(bugMessage);

  async function confirmReport(id: string) {
    if (isSupabaseConfigured) {
      try { await reportApi.confirm(id); setReports((await reportApi.list()).reports); }
      catch (error) { setModerationNotice(error instanceof Error ? error.message : 'לא ניתן לאשר כרגע.'); }
      return;
    }
    setReports(current => current.map(report => report.id === id ? { ...report, confirmations: report.confirmations + 1, expiresAt: Date.now() + REPORT_LIFETIME_MS } : report));
  }

  function notifyUser(userId: string, message: string) {
    try { window.localStorage.setItem('ravpekeach:moderation-notice:' + userId, message); } catch { /* local notice still appears in this app session */ }
    if (userId === clientUserId) setModerationNotice(message);
    else setModerationNotice('הדיווח הוסר; האזהרה נשמרה למכשיר שבו נוצר הדיווח.');
  }

  async function flagReportAsFalse(id: string) {
    if (isSupabaseConfigured) {
      try {
        const result = await reportApi.flag(id);
        setModerationNotice(result.message);
        const latest = await reportApi.list();
        setReports(latest.reports);
        if (latest.userStatus.blocked) setBlockedUserIds([clientUserId]);
      } catch (error) { setModerationNotice(error instanceof Error ? error.message : 'לא ניתן לסמן כרגע.'); }
      return;
    }
    const report = reports.find(item => item.id === id);
    if (!report) return;
    if (report.falseFlaggedBy.includes(clientUserId)) {
      setModerationNotice('כבר סימנת את הדיווח הזה כחשוד במכשיר הזה.');
      return;
    }
    const falseFlaggedBy = [...report.falseFlaggedBy, clientUserId];
    if (falseFlaggedBy.length < 2) {
      setReports(reports.map(item => item.id === id ? { ...item, falseFlaggedBy } : item));
      setModerationNotice('הדיווח סומן לבדיקה: ' + falseFlaggedBy.length + ' מתוך 2 סימונים.');
      return;
    }

    setReports(reports.filter(item => item.id !== id));
    const previousWarnings = authorWarnings[report.authorId] || 0;
    if (previousWarnings === 0) {
      const nextWarnings = { ...authorWarnings, [report.authorId]: 1 };
      setAuthorWarnings(nextWarnings);
      try { window.localStorage.setItem('ravpekeach:author-warnings', JSON.stringify(nextWarnings)); } catch { /* keep the warning in memory */ }
      notifyUser(report.authorId, 'אזהרה: הדיווח שלך הוסר אחרי שני סימונים כוזבים. דיווח נוסף שיוסר עלול לחסום פרסום מהמכשיר הזה.');
    } else {
      const nextBlocked = [...new Set([...blockedUserIds, report.authorId])];
      setBlockedUserIds(nextBlocked);
      try { window.localStorage.setItem('ravpekeach:blocked-users', JSON.stringify(nextBlocked)); } catch { /* keep the block in memory */ }
      notifyUser(report.authorId, 'הפרסום נחסם במכשיר הזה אחרי אזהרה קודמת ודיווח נוסף שהוסר.');
    }
  }

  function searchStationsManually() {
    setStationMode('manual');
    setShowBusStops(true);
    setView('map');
    setBusStopRetryToken(token => token + 1);
  }

  function locateMe() {
    if (!navigator.geolocation) {
      setLocationStatus('error');
      return;
    }
    setLocationStatus('loading');
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        setUserPosition([coords.latitude, coords.longitude]);
        setStationMode('nearby');
        setShowBusStops(true);
        setLocationStatus('ready');
        setView('map');
      },
      () => setLocationStatus('error'),
      { enableHighAccuracy: false, timeout: 12000, maximumAge: 60000 }
    );
  }

  function closeReport() {
    setShowReport(false);
    setMapPosition(null);
  }

  async function addReport() {
    if (blockedUserIds.includes(clientUserId)) {
      setModerationNotice('הפרסום מהמכשיר הזה חסום אחרי אזהרות קודמות.');
      return;
    }
    if (!newLine.trim() || !newDirection.trim() || !newLocation.trim() || !mapPosition) return;

    if (isSupabaseConfigured) {
      try {
        await reportApi.create({ line: newLine.trim(), direction: newDirection.trim(), location: newLocation.trim(), latitude: mapPosition[0], longitude: mapPosition[1] });
        setReports((await reportApi.list()).reports);
        closeReport(); setNewLine(''); setNewDirection(''); setNewLocation('');
      } catch (error) { setModerationNotice(error instanceof Error ? error.message : 'לא ניתן לפרסם כרגע.'); }
      return;
    }

    setReports(current => [{
      id: String(Date.now()),
      authorId: clientUserId,
      falseFlaggedBy: [],
      line: newLine.trim(),
      direction: newDirection.trim(),
      location: newLocation.trim(),
      time: new Date().toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' }),
      confirmations: 1,
      expiresAt: Date.now() + REPORT_LIFETIME_MS,
      position: mapPosition,
    }, ...current]);

    closeReport();
    setNewLine('');
    setNewDirection('');
    setNewLocation('');
  }

  const privacySections: Array<{ title: string; body: string }> = language === 'en' ? [{"title":"About Rav Pekeach","body":"Rav Pekeach is a community app for public transit riders to view reports and bus stops. User reports are not verified by the app operator and do not replace official guidance from a transit operator or public authority."},{"title":"Operator and contact details","body":"Service operator: Rav Pekeach. Before a public launch, the controller’s legal name and a dedicated privacy contact method must be published here. For privacy requests, use the published privacy contact. A request from “Report a problem” is sent only if you choose to submit it through an external app."},{"title":"Information processed and why","body":"Precise location is accessed only after you tap “My location” and approve the browser prompt. It is used to request bus stops within 5 km from the public OpenStreetMap Overpass service. When you submit a report, its entered details and map coordinates are stored in the shared Supabase database to display and moderate reports. Manual search sends the visible map area to Overpass. Opening a Google Maps stop link sends the coordinates to Google. Manual map search remains available without location permission."},{"title":"Reports and device preferences","body":"The app does not ask riders to register or log in. It creates a pseudonymous Supabase anonymous account so reports and moderation decisions can be shared across devices. A session token, stop cache, language, dark mode and accessibility preference are stored in browser localStorage. Clearing site storage creates a new anonymous account and may bypass account-based moderation."},{"title":"Third-party services","body":"The app uses Supabase for anonymous sessions, shared report storage and moderation; OpenStreetMap map tiles and Overpass for bus-stop data; and links to Google Maps. The problem-report button opens a WhatsApp or email draft; nothing is sent until you press Send. These providers may receive network data or content needed for their service under their own policies and terms."},{"title":"Retention, security and your rights","body":"Reports remain visible for 30 minutes after the latest confirmation; expired reports are removed from the database on a later list request. False-report flags are removed with the report. Moderation warnings and blocks are retained with the anonymous account to enforce the moderation process. Do not post sensitive or unnecessary personal information. You may request access to or correction of personal information using the dedicated privacy contact published here."},{"title":"Use and limitation of responsibility","body":"Community reports may be inaccurate, incomplete or out of date. Do not rely on them for safety decisions or as a substitute for official information. The service is provided as is; the operator does not guarantee availability, accuracy or continuity. This section does not limit rights or duties that cannot be waived under applicable law."},{"title":"Policy changes","body":"This policy may change when the app or its data practices change. Last updated: December 29, 2026."}] : [{"title":"אודות רב פקח","body":"רב פקח היא אפליקציית קהילה לנוסעי תחבורה ציבורית להצגת דיווחים ותחנות. המידע שמפרסמים משתמשים אינו מאומת על ידי מפעיל האפליקציה ואינו תחליף להנחיות רשמיות של מפעיל תחבורה או רשות מוסמכת."},{"title":"מפעיל/ת ופרטי קשר","body":"מפעיל/ת השירות: רב פקח. לפני השקה ציבורית יש לפרסם כאן את שם בעל/ת השליטה ודרך קשר ייעודית לפניות פרטיות. אפשר לפתוח פנייה דרך כפתור „דווח על תקלה”; המידע יימסר רק אם תבחרו לשלוח אותו באפליקציה חיצונית."},{"title":"איזה מידע מעובד ולשם מה","body":"מיקום מדויק מתקבל רק אחרי לחיצה על „המיקום שלי” ואישור הדפדפן. המיקום משמש לבקשת תחנות בטווח של עד 5 ק״מ משירות Overpass של OpenStreetMap. בעת שליחת דיווח, הפרטים שהוזנו וקואורדינטות המפה נשמרים במסד Supabase המשותף להצגת הדיווחים ולניהולם. בחיפוש ידני נשלחים גבולות אזור המפה ל־Overpass. פתיחת קישור Google Maps מתחנת אוטובוס מעבירה את הקואורדינטות ל־Google. אפשר להשתמש בחיפוש ידני ללא הרשאת מיקום."},{"title":"דיווחים והעדפות במכשיר","body":"האפליקציה אינה מבקשת הרשמה או כניסה. היא יוצרת חשבון אנונימי מזוהה־בדוי ב־Supabase כדי לשתף דיווחים והחלטות ניהול בין משתמשים. אסימון התחברות, מטמון תחנות, שפה, מצב כהה והעדפת נגישות נשמרים ב־localStorage בדפדפן. מחיקת אחסון האתר יוצרת חשבון אנונימי חדש ועלולה לעקוף ניהול משתמשים המבוסס על החשבון."},{"title":"שירותים חיצוניים","body":"האפליקציה משתמשת ב־Supabase לניהול חשבונות אנונימיים, שמירת דיווחים וניהול תוכן; באריחי מפה של OpenStreetMap וב־Overpass לנתוני תחנות; ובקישורים ל־Google Maps. כפתור התקלה פותח טיוטה ב־WhatsApp או בדוא״ל, ורק לחיצה על שליחה מעבירה את תוכן הטיוטה. הספקים עשויים לקבל נתוני רשת או תוכן הדרושים לשירות, לפי המדיניות והתנאים שלהם."},{"title":"שמירה, אבטחה וזכויות","body":"הדיווחים מוצגים במשך 30 דקות מהאישור האחרון; דיווחים שפג תוקפם נמחקים מהמסד בבקשת רשימה מאוחרת יותר. סימוני כזב נמחקים יחד עם הדיווח. אזהרות וחסימות נשמרות לצד החשבון האנונימי לצורך ניהול התהליך. אל תפרסמו מידע רגיש או פרטים אישיים שאינם נחוצים. אפשר לבקש עיון או תיקון דרך פרטי הקשר הייעודיים שיפורסמו כאן."},{"title":"שימוש והגבלת אחריות","body":"הדיווחים הם תוכן קהילתי שעלול להיות שגוי, חלקי או לא עדכני. אין להסתמך עליו לצורך החלטה בטיחותית או כתחליף למידע רשמי. השירות ניתן כפי שהוא; מפעיל האפליקציה אינו מבטיח זמינות, דיוק או רציפות. אין בסעיף זה כדי לגרוע מזכויות או מחובות שאי אפשר להתנות עליהן לפי דין."},{"title":"שינויים במדיניות","body":"מדיניות זו עשויה להתעדכן כאשר האפליקציה או אופן עיבוד המידע ישתנו. תאריך העדכון האחרון: 29.12.2026."}];
  return (
    <main className={["app", darkMode ? "dark-mode" : "", accessibilityMode ? "accessibility-mode" : ""].filter(Boolean).join(" ")} dir={language === "he" ? "rtl" : "ltr"} lang={language} onKeyDown={event => { if (event.key === "Escape") { setSettingsOpen(false); setShowAbout(false); } }}>
      <header className="topbar">
        <div className="brand">
          <span className="brand-icon"><InspectorLogo className="brand-mark" /></span>
          <div>
            <h1>{t("רב פקח", "Rav Pekeach")}</h1>
            <p>{t("נוסעים מעודכנים, נוסעים חכמים", "Ride informed. Ride smart.")}</p>
          </div>
        </div>
        <div className="topbar-actions"><span className="live"><i /> LIVE</span><button className="settings-trigger" aria-label={t("הגדרות", "Settings")} onClick={() => setSettingsOpen(true)}><span aria-hidden="true">☰</span><span>{t("הגדרות", "Settings")}</span></button></div>
      </header>

      <section className="hero">
        <div>
          <span className="eyebrow">{t("קהילת התחבורה הציבורית", "PUBLIC TRANSIT COMMUNITY")}</span>
          <h2>{t("נוסעים בראש שקט.", "Travel with confidence.")}</h2>
          <p>{t("דיווחים מהשטח, בזמן אמת, מכל רחבי ישראל.", "Community updates from across Israel.")}</p>
        </div>
        <div className="hero-bus logo-hero" aria-hidden="true"><InspectorLogo className="hero-mark" /></div>
      </section>

      <section className="content">
        <div className="section-heading">
          <div>
            <h2>{t("דיווחים פעילים", "Active reports")}</h2>
            <p>{language === "en" ? `${filteredReports.length} reports · each stays active for 30 minutes` : `${filteredReports.length} דיווחים במערכת · כל דיווח פעיל למשך 30 דקות`}</p>
          </div>
          <button className="report-button" disabled={blockedUserIds.includes(clientUserId)} onClick={() => setShowReport(true)}>
            {blockedUserIds.includes(clientUserId) ? t('הפרסום חסום במכשיר זה', 'Posting is blocked on this device') : t('＋ דווח על פקח', '＋ Report an inspector')}
          </button>
        </div>

        <input
          className="search"
          aria-label={t("חיפוש דיווחים", "Search reports")}
          placeholder={t("🔎  חיפוש לפי קו, כיוון או מיקום...", "🔎  Search line, direction or location...")}
          value={search}
          onChange={event => setSearch(event.target.value)}
        />

        <div className="view-switch">
          <button
            className={view === 'list' ? 'selected' : ''}
            onClick={() => setView('list')}
          >{t("☷ רשימה", "☷ List")}</button>
          <button
            className={view === 'map' ? 'selected' : ''}
            onClick={() => setView('map')}
          >{t("⌖ מפה", "⌖ Map")}</button>
        </div>

        {moderationNotice && <div className="moderation-notice" role="status">{moderationNotice}<button type="button" aria-label="סגור הודעה" onClick={() => { setModerationNotice(''); try { window.localStorage.removeItem('ravpekeach:moderation-notice:' + clientUserId); } catch { /* ignore */ } if (isSupabaseConfigured) void reportApi.acknowledgeNotice(); }}>✕</button></div>}

        {view === 'list' ? (
          <div className="reports">
            {filteredReports.map(report => (
              <article className="report-card" key={report.id}>
                <div className="card-top">
                  <div className="line-number">{report.line}</div>
                  <span className="status">{t("● דיווח פעיל", "● Active report")}</span>
                </div>
                <h3>{t("קו {report.line}", "Line {report.line}")}</h3>
                <p className="direction">{report.direction}</p>
                <div className="location">📍 {report.location}</div>
                <div className="card-bottom">
                  <span>🕒 {report.time}</span>
                  <span>✓ {report.confirmations} אישורים</span>
                </div>
                <button className="confirm-button" onClick={() => confirmReport(report.id)}>
                  ✓ מאשר שהדיווח עדיין רלוונטי
                </button>
                <button className="false-report-button" disabled={report.falseFlaggedBy.includes(clientUserId)} onClick={() => flagReportAsFalse(report.id)}>
                  ⚑ דווח על דיווח כוזב ({report.falseFlaggedBy.length}/2)
                </button>
              </article>
            ))}
            {filteredReports.length === 0 && (
              <p className="empty">{t("לא נמצאו דיווחים מתאימים.", "No matching reports found.")}</p>
            )}
          </div>
        ) : (
          <section className="map-card" aria-label="מפת דיווחים">
            <div className="map-caption">
              <div className="map-caption-copy">
                <strong>{t("מפת דיווחים ותחנות אוטובוס", "Reports and bus stops")}</strong>
                <span>{mappedReports.length} דיווחים · {showBusStops ? busStops.length + (stationMode === 'nearby' ? ' תחנות עד 5 ק״מ' : ' תחנות באזור המפה') : 'שכבת התחנות כבויה'}</span>
              </div>
              <div className="map-actions">
              <button className="locate-button" onClick={locateMe} disabled={locationStatus === 'loading'}>
                <span className="map-action-icon" aria-hidden="true">{locationStatus === 'loading' ? '…' : '⌖'}</span>
                <span className="map-action-label">{locationStatus === 'loading' ? t('מאתר…', 'Locating…') : t('המיקום שלי', 'My location')}</span>
              </button>
              <button className={stationMode === 'manual' ? 'bus-stop-toggle selected' : 'bus-stop-toggle'} onClick={searchStationsManually}>
                <span className="map-action-icon" aria-hidden="true">⌕</span><span className="map-action-label">{t('חיפוש ידני', 'Search map')}</span>
              </button>
              <button className={showBusStops ? 'bus-stop-toggle selected' : 'bus-stop-toggle'} aria-pressed={showBusStops} onClick={() => setShowBusStops(current => !current)}>
                <span className="map-action-icon" aria-hidden="true">♧</span><span className="map-action-label">{showBusStops ? t('תחנות מוצגות', 'Stops shown') : t('הצג תחנות', 'Show stops')}</span>
              </button>
              </div>
            </div>
            <p className="map-privacy-note">{stationMode === 'nearby' ? 'מצב קרוב אליי: נטענות תחנות ברדיוס של עד 5 ק״מ רק אחרי לחיצה על המיקום שלי.' : 'חיפוש ידני: הזז והתקרב במפה לאזור הרצוי; נטענות רק התחנות באזור המפה.'} גבולות האזור או מיקום החיפוש נשלחים לשירות נתוני התחבורה.</p>
            <input className="stop-search" aria-label={t("חיפוש תחנה בשם או במספר", "Search stop by name or number")} placeholder={t("חפש תחנה בשם או במספר…", "Search stops by name or number…")} value={stationSearch} onChange={event => setStationSearch(event.target.value)} />
            {locationStatus === 'ready' && <p className="location-status">המפה ממורכזת סביב המיקום שלך.</p>}
            {locationStatus === 'error' && <p className="location-status error">לא הצלחנו לקבל מיקום. בדוק את הרשאת המיקום בדפדפן או השתמש במפה ידנית.</p>}
            {showBusStops && (
              <p className={'bus-stop-status ' + busStopStatus}>
                {busStopStatus === 'need-location' && 'לחץ על ״המיקום שלי״ כדי לטעון תחנות עד 5 ק״מ, או בחר ״חיפוש ידני״.'}
                {busStopStatus === 'zoom' && 'התקרב לרמת רחוב באזור המבוקש כדי לטעון תחנות.'}
                {busStopStatus === 'loading' && 'טוען תחנות אוטובוס בסביבה…'}
                {busStopStatus === 'ready' && (stationMode === 'nearby' ? 'תחנות ברדיוס 5 ק״מ: ' : 'תחנות באזור המפה: ') + busStops.length + ' · OpenStreetMap'}
                {busStopStatus === 'cached' && 'מציג ' + busStops.length + ' תחנות שמורות מקומית; ייתכן שהנתונים אינם עדכניים.' + (busStopError ? ' ' + busStopError : '')}
                {busStopStatus === 'empty' && 'לא נמצאו תחנות באזור הזה ב־OpenStreetMap.'}
                {busStopStatus === 'error' && <>טעינת התחנות נכשלה ({busStopError}). <button type="button" className="retry-button" onClick={() => setBusStopRetryToken(token => token + 1)}>{t("נסה שוב", "Retry")}</button></>}
              </p>
            )}
            <div className="map-canvas map-results">
              <MapContainer center={DEFAULT_CENTER} zoom={14} scrollWheelZoom>
                <RecenterMap position={userPosition} />
                {userPosition && (
                  <CircleMarker center={userPosition} radius={8} pathOptions={{ color: '#ffffff', weight: 3, fillColor: '#1674d1', fillOpacity: 1 }}>
                    <Popup>{t("המיקום שלך", "Your location")}</Popup>
                  </CircleMarker>
                )}
                <TileLayer
                  attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
                  url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
                />
                <FitReports reports={mappedReports} />
                <BusStopsLayer enabled={showBusStops} mode={stationMode} position={userPosition} onStops={setBusStops} onStatus={setBusStopStatus} onError={setBusStopError} retryToken={busStopRetryToken} />
                {mappedReports.map(report => (
                  <CircleMarker
                    key={'report-' + report.id}
                    center={report.position}
                    radius={9}
                    pathOptions={{ color: '#ffffff', weight: 3, fillColor: '#1674d1', fillOpacity: 1 }}
                  >
                    <Popup>
                      <strong>{t("קו {report.line}", "Line {report.line}")}</strong>
                      <div>{report.direction}</div>
                      <div>📍 {report.location}</div>
                      <div>🕒 {report.time} · ✓ {report.confirmations} אישורים</div>
                      <button className="map-confirm" onClick={() => confirmReport(report.id)}>
                        אשר שהדיווח עדיין רלוונטי
                      </button>
                      <button className="false-report-button" disabled={report.falseFlaggedBy.includes(clientUserId)} onClick={() => flagReportAsFalse(report.id)}>
                        ⚑ דווח כוזב ({report.falseFlaggedBy.length}/2)
                      </button>
                    </Popup>
                  </CircleMarker>
                ))}
                {showBusStops && matchingBusStops.map(stop => (
                  <CircleMarker
                    key={'stop-' + stop.id}
                    center={[stop.lat, stop.lon]}
                    radius={5}
                    pathOptions={{ color: '#ffffff', weight: 2, fillColor: '#ed8123', fillOpacity: 1 }}
                  >
                    <Popup>
                      <strong>🚏 {stop.name}</strong>
                      {stop.stopNumber ? <div>מספר תחנה במקור: {stop.stopNumber}</div> : <div>{t("מספר תחנה לא זמין במקור המפה", "Stop number not available in map source")}</div>}
                      {stop.routes && <div>קווים: {stop.routes}</div>}
                      <div>{t("מיקום לפי OpenStreetMap", "Location from OpenStreetMap")}</div>
                      <a className="google-maps-link" href={'https://www.google.com/maps/search/?api=1&query=' + stop.lat + ',' + stop.lon} target="_blank" rel="noopener noreferrer">{t("בדוק מיקום ב־Google Maps", "Check location in Google Maps")}</a>
                    </Popup>
                  </CircleMarker>
                ))}
              </MapContainer>
            </div>
            {mappedReports.length === 0 && (
              <p className="map-empty">{t("אין דיווחים פעילים להצגה. אפשר להוסיף דיווח ולבחור לו נקודה במפה.", "No active reports yet. Add a report and select a point on the map.")}</p>
            )}
          </section>
        )}
      </section>

      {settingsOpen && <div className="settings-backdrop" onClick={() => setSettingsOpen(false)}><aside className="settings-drawer" role="dialog" aria-modal="true" aria-labelledby="settings-title" onClick={event => event.stopPropagation()}><div className="settings-head"><div><span className="eyebrow">RAV PEKEACH</span><h2 id="settings-title">{t("הגדרות", "Settings")}</h2></div><button className="close settings-close" onClick={() => setSettingsOpen(false)} aria-label={t("סגירה", "Close")}>✕</button></div><p className="settings-intro">{t("התאמה אישית של חוויית הנסיעה", "Make the app comfortable for you")}</p><div className="setting-row"><div className="setting-copy"><strong>{t("מראה", "Appearance")}</strong><span>{t("בחר ערכת צבעים שנוחה לעיניים", "Choose a comfortable color theme")}</span></div><button className={darkMode ? "switch on" : "switch"} role="switch" aria-checked={darkMode} onClick={() => setDarkMode(value => { const next = !value; window.localStorage.setItem('ravpekeach:dark-mode', String(next)); return next; })}><i /></button></div><div className="setting-row"><div className="setting-copy"><strong>{t("נגישות מוגברת", "Accessibility display")}</strong><span>{t("טקסט גדול יותר, ניגודיות חזקה ופחות תנועה", "Larger text, stronger contrast and less motion")}</span></div><button className={accessibilityMode ? "switch on" : "switch"} role="switch" aria-label={t("נגישות מוגברת", "Accessibility display")} aria-checked={accessibilityMode} onClick={() => setAccessibilityMode(value => { const next = !value; window.localStorage.setItem('ravpekeach:accessibility-mode', String(next)); return next; })}><i /></button></div><div className="setting-row"><div className="setting-copy"><strong>{t("שפה", "Language")}</strong><span>{t("שפת הממשק", "Interface language")}</span></div><div className="language-picker"><button className={language === "he" ? "language-option active" : "language-option"} onClick={() => { setLanguage("he"); window.localStorage.setItem('ravpekeach:language', 'he'); }}>עברית</button><button className={language === "en" ? "language-option active" : "language-option"} onClick={() => { setLanguage("en"); window.localStorage.setItem('ravpekeach:language', 'en'); }}>English</button></div></div><button type="button" className="settings-about-button" onClick={() => setShowAbout(true)}><span className="about-icon" aria-hidden="true">ⓘ</span><span className="about-link-copy"><strong>{t("אודות ומדיניות פרטיות", "About and privacy")}</strong><small>{t("מידע על השימוש והנתונים", "How the app uses information")}</small></span><span className="about-chevron" aria-hidden="true">›</span></button><div className="settings-foot">{t("ההעדפות נשמרות במכשיר הזה.", "Your preferences are saved on this device.")}</div></aside></div>}

      {showAbout && (
        <div className="about-backdrop" onClick={event => event.target === event.currentTarget && setShowAbout(false)}>
          <section className="about-panel" role="dialog" aria-modal="true" aria-labelledby="about-title">
            <div className="about-panel-head"><div><span className="eyebrow">RAV PEKEACH</span><h2 id="about-title">{t("אודות ומדיניות פרטיות", "About and privacy")}</h2><p>{t("עודכן 29.12.2026", "Updated December 29, 2026")}</p></div><button className="close about-close" aria-label={t("סגירה", "Close")} onClick={() => setShowAbout(false)}>✕</button></div>
            <div className="policy-draft-note"><strong>{t("חשוב לדעת", "Please note")}</strong><span>{t("המידע מתאר את אופן פעילות השירות. יש לפרסם כאן את שמו המשפטי של מפעיל השירות ופרטי קשר ייעודיים לפניות פרטיות. המדיניות אינה מבטיחה פטור מאחריות ואינה תחליף לייעוץ משפטי.", "This notice describes how the service operates. Publish the operator’s legal name and dedicated privacy contact details here. It cannot guarantee immunity from liability or replace legal advice.")}</span></div>
            <div className="policy-sections">{privacySections.map((section, index) => <article className="policy-section" key={section.title}><span className="policy-index">{String(index + 1).padStart(2, '0')}</span><div><h3>{section.title}</h3><p>{section.body}</p></div></article>)}</div>
            <div className="about-panel-foot">{t("אין באפליקציה כרגע חשבון או שרת ייעודי לדיווחים.", "The app currently has no account system or dedicated report server.")}</div>
          </section>
        </div>
      )}

      {showReport && (
        <div className="modal-backdrop" onClick={event => event.target === event.currentTarget && closeReport()}>
          <section className="modal" role="dialog" aria-modal="true" aria-labelledby="report-title">
            <button className="close" aria-label={t("סגירה", "Close")} onClick={closeReport}>✕</button>
            <h2 id="report-title">דיווח על פקח</h2>
            <p>{t("בחר נקודה משוערת על מפת התחבורה. הדיווח יוסר אוטומטית אחרי 30 דקות.", "Choose an approximate point on the map. Reports expire after 30 minutes.")}</p>
            <label>מספר קו
              <input placeholder={t("לדוגמה: 18", "e.g. 18")} value={newLine} onChange={event => setNewLine(event.target.value)} />
            </label>
            <label>כיוון הנסיעה
              <input placeholder={t("לדוגמה: חיפה ← קריית אתא", "e.g. Haifa ← Kiryat Ata")} value={newDirection} onChange={event => setNewDirection(event.target.value)} />
            </label>
            <label>תחנה או אזור
              <input placeholder={t("שם התחנה או האזור", "Stop or area name")} value={newLocation} onChange={event => setNewLocation(event.target.value)} />
            </label>
            <div className="map-pick-label">
              <strong>{t("מיקום משוער במפה", "Approximate location on map")}</strong>
              <span>{mapPosition ? 'נבחר מיקום' : 'לחץ על המפה כדי לבחור נקודה'}</span>
            </div>
            <div className="map-canvas report-map">
              <MapContainer center={DEFAULT_CENTER} zoom={7} scrollWheelZoom>
                <TileLayer
                  attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
                  url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
                />
                <MapPicker position={mapPosition} onPick={setMapPosition} />
              </MapContainer>
            </div>
            <button
              className="report-button full"
              disabled={!newLine.trim() || !newDirection.trim() || !newLocation.trim() || !mapPosition}
              onClick={addReport}
            >{t("פרסם דיווח", "Publish report")}</button>
          </section>
        </div>
      )}

      {showBugReport && (
        <div className="modal-backdrop" onClick={event => event.target === event.currentTarget && setShowBugReport(false)}>
          <section className="modal bug-modal" role="dialog" aria-modal="true" aria-labelledby="bug-report-title">
            <button className="close" aria-label={t("סגירה", "Close")} onClick={() => setShowBugReport(false)}>✕</button>
            <h2 id="bug-report-title">{t("דווח על תקלה או באג", "Report a problem")}</h2>
            <p>{t("כתוב מה קרה ובאיזה מסך. ייפתח טיוטה ב־WhatsApp או בדוא״ל; ההודעה תישלח רק אחרי שתלחץ שליחה באפליקציה המתאימה.", "Describe what happened and where. This opens a draft in WhatsApp or email for you to send.")}</p>
            <label htmlFor="bug-description">{t("תיאור התקלה", "Describe the problem")}</label>
            <textarea id="bug-description" className="bug-description" maxLength={2000} placeholder={t("מה ניסית לעשות ומה קרה?", "What did you try, and what happened?")} value={bugDescription} onChange={event => setBugDescription(event.target.value)} />
            <div className="bug-report-actions">
              <a className={bugDescription.trim() ? 'bug-channel whatsapp' : 'bug-channel disabled'} href={bugWhatsAppHref} target="_blank" rel="noopener noreferrer" aria-disabled={!bugDescription.trim()} onClick={event => { if (!bugDescription.trim()) event.preventDefault(); }}>{t("פתח WhatsApp", "Open WhatsApp")}</a>
              <a className={bugDescription.trim() ? 'bug-channel email' : 'bug-channel disabled'} href={bugEmailHref} aria-disabled={!bugDescription.trim()} onClick={event => { if (!bugDescription.trim()) event.preventDefault(); }}>{t("פתח דוא״ל", "Open email")}</a>
            </div>
            <p className="bug-contact-note">{t("הדיווח יגיע אליך ל־053-967-9993 או ל־davidranenkaplan@gmail.com, לפי הבחירה.", "Choose WhatsApp or email to send your report.")}</p>
          </section>
        </div>
      )}

      <footer><span>{t("רב פקח © 2026 · דיווחי קהילה זמניים לנוסעי התחבורה הציבורית", "Rav Pekeach © 2026 · Temporary public transit community reports")}</span><button type="button" className="bug-report-link" onClick={() => { setBugDescription(''); setShowBugReport(true); }}>{t("🐞 דווח על תקלה / באג", "🐞 Report a problem")}</button></footer>
    </main>
  );
}

export default App;
