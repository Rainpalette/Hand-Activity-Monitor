import type { CalibrationRecord } from '../lib/history';

interface Props {
  records: CalibrationRecord[];
  onNote: (note: string) => void;
  onExport: (format: 'json' | 'csv') => void;
  onClear: () => void;
}

const QUALITY_COLOR = {
  good: '#4ade80',
  weak: '#fbbf24',
  bad: '#f87171',
} as const;

const when = (iso: string) => {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

const bestSeparation = (r: CalibrationRecord) =>
  r.channels.reduce((m, c) => Math.max(m, c.separation), 0);

export function HistoryCard({ records, onNote, onExport, onClear }: Props) {
  const latest = records[records.length - 1];
  const recent = [...records].reverse().slice(0, 4);

  return (
    <section className="ham-card">
      <header className="ham-card__head">
        <span>Calibration log</span>
        <strong>{records.length}</strong>
      </header>

      {latest ? (
        <>
          <label className="ham-note">
            <span>What did you just test?</span>
            <input
              type="text"
              value={latest.note}
              placeholder="e.g. writing Chinese / fast English / dim light"
              onChange={(e) => onNote(e.target.value)}
            />
          </label>

          <ul className="ham-recs">
            {recent.map((r) => (
              <li key={r.id}>
                <span className="ham-recs__dot" style={{ background: QUALITY_COLOR[r.quality] }} />
                <time>{when(r.at)}</time>
                <span className="ham-recs__note">{r.note || '(no note)'}</span>
                <span className="ham-recs__sep">{bestSeparation(r).toFixed(1)}x</span>
              </li>
            ))}
          </ul>

          <div className="ham-panel__actions">
            <button type="button" className="ham-btn ham-btn--small" onClick={() => onExport('json')}>
              Export JSON
            </button>
            <button type="button" className="ham-btn ham-btn--small" onClick={() => onExport('csv')}>
              Export CSV
            </button>
            <button
              type="button"
              className="ham-btn ham-btn--small"
              onClick={() => {
                if (window.confirm(`Delete all ${records.length} calibration records? This cannot be undone.`)) {
                  onClear();
                }
              }}
            >
              Clear
            </button>
          </div>
          <p className="ham-card__note">
            Every calibration (failures included) is archived automatically, stored in this
            browser and kept across reloads. JSON holds the full channel data plus the settings,
            frame rate and resolution at the time; CSV is one row per channel, ready for a spreadsheet.
          </p>
        </>
      ) : (
        <p className="ham-card__note">
          Nothing logged yet. Each calibration adds a record — run a few (writing Chinese, fast
          English, different lighting) and export them to compare. Far more reliable than any
          synthetic test.
        </p>
      )}
    </section>
  );
}
