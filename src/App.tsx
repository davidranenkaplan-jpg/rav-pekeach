
import { useState } from 'react';
import './App.css';

type Report = {
  id: number;
  line: string;
  direction: string;
  location: string;
  time: string;
  confirmations: number;
};

function App() {
  const [view, setView] = useState<'list' | 'map'>('list');
  const [search, setSearch] = useState('');
  const [reports, setReports] = useState<Report[]>([
    { id: 1, line: '947', direction: 'ירושלים ← חיפה', location: 'תחנה מרכזית חיפה', time: 'לפני 3 דקות', confirmations: 4 },
    { id: 2, line: '18', direction: 'מרכזית המפרץ ← קריית אתא', location: 'צומת קריית אתא', time: 'לפני 7 דקות', confirmations: 2 },
    { id: 3, line: '480', direction: 'ירושלים ← תל אביב', location: 'מחלף לטרון', time: 'לפני 12 דקות', confirmations: 6 },
  ]);

  const [showReport, setShowReport] = useState(false);
  const [newLine, setNewLine] = useState('');
  const [newDirection, setNewDirection] = useState('');
  const [newLocation, setNewLocation] = useState('');

  const filteredReports = reports.filter(report =>
    report.line.includes(search) ||
    report.location.includes(search) ||
    report.direction.includes(search)
  );

  function confirmReport(id: number) {
    setReports(old => old.map(report =>
      report.id === id
        ? { ...report, confirmations: report.confirmations + 1 }
        : report
    ));
  }

  function addReport() {
    if (!newLine.trim() || !newDirection.trim() || !newLocation.trim()) return;

    setReports(old => [{
      id: Date.now(),
      line: newLine,
      direction: newDirection,
      location: newLocation,
      time: 'הרגע',
      confirmations: 1
    }, ...old]);

    setShowReport(false);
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
            <p>{filteredReports.length} דיווחים במערכת</p>
          </div>
          <button className="report-button" onClick={() => setShowReport(true)}>
            ＋ דווח על פקח
          </button>
        </div>

        <input
          className="search"
          placeholder="🔎  חיפוש לפי קו, כיוון או מיקום..."
          value={search}
          onChange={e => setSearch(e.target.value)}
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
                <button
                  className="confirm-button"
                  onClick={() => confirmReport(report.id)}
                >
                  ✓ מאשר שהפקח עדיין כאן
                </button>
              </article>
            ))}
            {filteredReports.length === 0 && (
              <p className="empty">לא נמצאו דיווחים מתאימים.</p>
            )}
          </div>
        ) : (
          <div className="map-placeholder">
            <div className="map-symbol">📍</div>
            <h3>המפה של רב פקח</h3>
            <p>בשלב הבא נחבר מפה אמיתית עם תחנות אוטובוס ודיווחים חיים.</p>
            {filteredReports.map(report => (
              <div className="map-item" key={report.id}>
                קו {report.line} · {report.location}
              </div>
            ))}
          </div>
        )}
      </section>

      {showReport && (
        <div className="modal-backdrop">
          <div className="modal">
            <button className="close" onClick={() => setShowReport(false)}>✕</button>
            <h2>דיווח על פקח</h2>
            <p>שתף מידע עם נוסעים אחרים.</p>
            <input placeholder="מספר קו" value={newLine} onChange={e => setNewLine(e.target.value)} />
            <input placeholder="כיוון הנסיעה" value={newDirection} onChange={e => setNewDirection(e.target.value)} />
            <input placeholder="מיקום או תחנה" value={newLocation} onChange={e => setNewLocation(e.target.value)} />
            <button className="report-button full" onClick={addReport}>פרסם דיווח</button>
          </div>
        </div>
      )}

      <footer>רב פקח © 2026 · מידע קהילתי לנוסעי התחבורה הציבורית</footer>
    </main>
  );
}

export default App;
