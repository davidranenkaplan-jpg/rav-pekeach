import { useEffect, useState } from 'react';
import { CircleMarker, MapContainer, Popup, TileLayer, useMap, useMapEvents } from 'react-leaflet';
import 'leaflet/dist/leaflet.css';
import './App.css';

type MapPosition = [number, number];
type Report = {
  id: number;
  line: string;
  direction: string;
  location: string;
  time: string;
  confirmations: number;
  expiresAt: number;
  position: MapPosition;
};
type MappedReport = Report;

const DEFAULT_CENTER: MapPosition = [31.8, 34.85];
const REPORT_LIFETIME_MS = 30 * 60 * 1000;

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

function FitReports({ reports }: { reports: MappedReport[] }) {
  const map = useMap();

  useEffect(() => {
    if (reports.length === 1) {
      map.setView(reports[0].position, 13);
    } else if (reports.length > 1) {
      map.fitBounds(reports.map(report => report.position), { padding: [28, 28], maxZoom: 14 });
    }
  }, [map, reports]);

  return null;
}

function App() {
  const [view, setView] = useState<'list' | 'map'>('list');
  const [search, setSearch] = useState('');
  const [reports, setReports] = useState<Report[]>([]);
  const [showReport, setShowReport] = useState(false);
  const [newLine, setNewLine] = useState('');
  const [newDirection, setNewDirection] = useState('');
  const [newLocation, setNewLocation] = useState('');
  const [mapPosition, setMapPosition] = useState<MapPosition | null>(null);

  useEffect(() => {
    const cleanup = window.setInterval(() => {
      setReports(current => current.filter(report => report.expiresAt > Date.now()));
    }, 30_000);
    return () => window.clearInterval(cleanup);
  }, []);

  const filteredReports = reports.filter(report =>
    report.line.includes(search) ||
    report.location.includes(search) ||
    report.direction.includes(search)
  );
  const mappedReports = filteredReports;

  function confirmReport(id: number) {
    setReports(current => current.map(report =>
      report.id === id
        ? { ...report, confirmations: report.confirmations + 1, expiresAt: Date.now() + REPORT_LIFETIME_MS }
        : report
    ));
  }

  function closeReport() {
    setShowReport(false);
    setMapPosition(null);
  }

  function addReport() {
    if (!newLine.trim() || !newDirection.trim() || !newLocation.trim() || !mapPosition) return;

    setReports(current => [{
      id: Date.now(),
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

  return (
    <main className="app" dir="rtl">
      <header className="topbar">
        <div className="brand">
          <span className="brand-icon">🚌</span>
          <div>
            <h1>רב פקח</h1>
            <p>נוסעים מעודכנים, נוסעים חכמים</p>
          </div>
        </div>
        <span className="live"><i /> LIVE</span>
      </header>

      <section className="hero">
        <div>
          <span className="eyebrow">קהילת התחבורה הציבורית</span>
          <h2>נוסעים בראש שקט.</h2>
          <p>דיווחים מהשטח, בזמן אמת, מכל רחבי ישראל.</p>
        </div>
        <div className="hero-bus">🚌</div>
      </section>

      <section className="content">
        <div className="section-heading">
          <div>
            <h2>דיווחים פעילים</h2>
            <p>{filteredReports.length} דיווחים במערכת · כל דיווח פעיל למשך 30 דקות</p>
          </div>
          <button className="report-button" onClick={() => setShowReport(true)}>
            ＋ דווח על פקח
          </button>
        </div>

        <input
          className="search"
          aria-label="חיפוש דיווחים"
          placeholder="🔎  חיפוש לפי קו, כיוון או מיקום..."
          value={search}
          onChange={event => setSearch(event.target.value)}
        />

        <div className="view-switch">
          <button
            className={view === 'list' ? 'selected' : ''}
            onClick={() => setView('list')}
          >☷ רשימה</button>
          <button
            className={view === 'map' ? 'selected' : ''}
            onClick={() => setView('map')}
          >⌖ מפה</button>
        </div>

        {view === 'list' ? (
          <div className="reports">
            {filteredReports.map(report => (
              <article className="report-card" key={report.id}>
                <div className="card-top">
                  <div className="line-number">{report.line}</div>
                  <span className="status">● דיווח פעיל</span>
                </div>
                <h3>קו {report.line}</h3>
                <p className="direction">{report.direction}</p>
                <div className="location">📍 {report.location}</div>
                <div className="card-bottom">
                  <span>🕒 {report.time}</span>
                  <span>✓ {report.confirmations} אישורים</span>
                </div>
                <button className="confirm-button" onClick={() => confirmReport(report.id)}>
                  ✓ מאשר שהדיווח עדיין רלוונטי
                </button>
              </article>
            ))}
            {filteredReports.length === 0 && (
              <p className="empty">לא נמצאו דיווחים מתאימים.</p>
            )}
          </div>
        ) : (
          <section className="map-card" aria-label="מפת דיווחים">
            <div className="map-caption">
              <strong>דיווחים לפי מיקום</strong>
              <span>{mappedReports.length} נקודות במפה</span>
            </div>
            <div className="map-canvas map-results">
              <MapContainer center={DEFAULT_CENTER} zoom={7} scrollWheelZoom>
                <TileLayer
                  attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
                  url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
                />
                <FitReports reports={mappedReports} />
                {mappedReports.map(report => (
                  <CircleMarker
                    key={report.id}
                    center={report.position}
                    radius={9}
                    pathOptions={{ color: '#ffffff', weight: 3, fillColor: '#1674d1', fillOpacity: 1 }}
                  >
                    <Popup>
                      <strong>קו {report.line}</strong>
                      <div>{report.direction}</div>
                      <div>📍 {report.location}</div>
                      <div>🕒 {report.time} · ✓ {report.confirmations} אישורים</div>
                      <button className="map-confirm" onClick={() => confirmReport(report.id)}>
                        אשר שהדיווח עדיין רלוונטי
                      </button>
                    </Popup>
                  </CircleMarker>
                ))}
              </MapContainer>
            </div>
            {mappedReports.length === 0 && (
              <p className="map-empty">אין דיווחים פעילים להצגה. אפשר להוסיף דיווח ולבחור לו נקודה במפה.</p>
            )}
          </section>
        )}
      </section>

      {showReport && (
        <div className="modal-backdrop" onClick={event => event.target === event.currentTarget && closeReport()}>
          <section className="modal" role="dialog" aria-modal="true" aria-labelledby="report-title">
            <button className="close" aria-label="סגירה" onClick={closeReport}>✕</button>
            <h2 id="report-title">דיווח על פקח</h2>
            <p>בחר נקודה משוערת על מפת התחבורה. הדיווח יוסר אוטומטית אחרי 30 דקות.</p>
            <label>מספר קו
              <input placeholder="לדוגמה: 18" value={newLine} onChange={event => setNewLine(event.target.value)} />
            </label>
            <label>כיוון הנסיעה
              <input placeholder="לדוגמה: חיפה ← קריית אתא" value={newDirection} onChange={event => setNewDirection(event.target.value)} />
            </label>
            <label>תחנה או אזור
              <input placeholder="שם התחנה או האזור" value={newLocation} onChange={event => setNewLocation(event.target.value)} />
            </label>
            <div className="map-pick-label">
              <strong>מיקום משוער במפה</strong>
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
            >פרסם דיווח</button>
          </section>
        </div>
      )}

      <footer>רב פקח © 2026 · דיווחי קהילה זמניים לנוסעי התחבורה הציבורית</footer>
    </main>
  );
}

export default App;
