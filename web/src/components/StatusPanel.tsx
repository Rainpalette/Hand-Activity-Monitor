import type { ActivityConfig } from '../lib/activity';
import { HYSTERESIS, activationThreshold, formatDuration } from '../lib/activity';
import type { CalibrationState } from '../lib/calibration';
import { isClamped, thresholdFrom } from '../lib/calibration';
import type { CalibrationRecord } from '../lib/history';
import type { Phase, Snapshot } from '../hooks/useHandActivity';
import { HistoryCard } from './HistoryCard';
import { Sparkline } from './Sparkline';

interface Props {
  phase: Phase;
  snapshot: Snapshot;
  config: ActivityConfig;
  setConfig: (next: ActivityConfig) => void;
  showSkeleton: boolean;
  setShowSkeleton: (next: boolean) => void;
  calibration: CalibrationState;
  calibrated: boolean;
  phoneReady: boolean;
  phoneError: string | null;
  appliedCalibration: CalibrationRecord | null;
  setThresholdFactor: (factor: number) => void;
  records: CalibrationRecord[];
  onNote: (note: string) => void;
  onExport: (format: 'json' | 'csv') => void;
  onClearHistory: () => void;
  onStart: () => void;
  onStop: () => void;
  onReset: () => void;
  onCalibrate: () => void;
}

const pct = (v: number) => `${Math.round(v * 100)}%`;

const LIVE_TEXT = { active: 'moving', still: 'still', absent: 'no hand' } as const;

export function StatusPanel({
  phase, snapshot, config, setConfig, showSkeleton, setShowSkeleton,
  calibration, calibrated, phoneReady, phoneError, appliedCalibration, setThresholdFactor,
  records, onNote, onExport, onClearHistory,
  onStart, onStop, onReset, onCalibrate,
}: Props) {
  const {
    status, motion, focusRatio, absentShare, totals, elapsed, history, state,
    translation, articulation, thumbShare, phoneHeld, phoneScore, phoneDebug, phoneRuns,
    trackingGlitches,
  } = snapshot;
  const running = phase === 'running';
  const calibrating = calibration.phase === 'idle' || calibration.phase === 'work';
  const decomposed = config.metric === 'decomposed';
  const seen = totals.active + totals.still;
  const threshold = activationThreshold(config);
  const motionFill = Math.min(motion / Math.max(threshold * 3, 1e-6), 1);
  const patch = (next: Partial<ActivityConfig>) => setConfig({ ...config, ...next });
  const result = calibration.result;
  const stale =
    result && (result.metric !== config.metric || result.percentile !== config.percentile);
  const applied = appliedCalibration;
  // The noise floor is holding the threshold up: lowering the factor only causes false positives
  const clamped =
    applied?.channels.some((c) => isClamped(c, config.thresholdFactor)) ?? false;
  // What the current slider position would give, versus what is actually in effect
  const activeThreshold = (name: string) =>
    name === 'translation'
      ? config.thrTranslation
      : name === 'articulation'
        ? config.thrArticulation
        : config.threshold;
  const plan = (applied?.channels ?? []).map((c) => ({
    label: c.label,
    would: thresholdFrom(c, config.thresholdFactor),
    active: activeThreshold(c.name),
  }));
  const drifted = plan.some((p) => Math.abs(p.would - p.active) > 0.005);

  return (
    <aside className="ham-panel">
      <div className="ham-panel__actions">
        {running ? (
          <button type="button" className="ham-btn" onClick={onStop}>Stop</button>
        ) : (
          <button type="button" className="ham-btn ham-btn--primary" onClick={onStart}>Start</button>
        )}
        <button type="button" className="ham-btn" onClick={onReset} disabled={!running}>
          Reset stats
        </button>
        <label className="ham-switch">
          <input type="checkbox" checked={showSkeleton}
                 onChange={(e) => setShowSkeleton(e.target.checked)} />
          Skeleton
        </label>
        <label className="ham-switch">
          <input type="checkbox" checked={config.filter}
                 onChange={(e) => patch({ filter: e.target.checked })} />
          Smoothing
        </label>
        <label className="ham-switch">
          <input type="checkbox" checked={decomposed}
                 onChange={(e) => patch({ metric: e.target.checked ? 'decomposed' : 'percentile' })} />
          Decompose
        </label>
        <label className="ham-switch">
          <input type="checkbox" checked={config.detectPhone}
                 onChange={(e) => patch({ detectPhone: e.target.checked })} />
          Phone detection
        </label>
        <label className="ham-switch">
          <input type="checkbox" checked={config.facing === 'environment'}
                 onChange={(e) => patch({ facing: e.target.checked ? 'environment' : 'user' })} />
          Rear camera
        </label>
      </div>

      {config.detectPhone && (
        <section className="ham-card">
          <header className="ham-card__head">
            <span>Phone detection</span>
            <strong style={{ color: phoneHeld ? '#fb923c' : undefined }}>
              {!running
                ? 'waiting for camera'
                : !phoneReady
                  ? 'loading…'
                  : phoneHeld
                    ? 'on the phone ' + Math.round(phoneScore * 100) + '%'
                    : 'no phone'}
            </strong>
          </header>

          {phoneError && (
            <p className="ham-card__warn">Model failed to load: {phoneError}</p>
          )}

          <p className="ham-card__note">
            <strong>{phoneRuns}</strong> detections so far
            {phoneRuns === 0 && running && ' — detection only runs while a hand is visible, so put your hand in frame'}
            {!running && ' — the camera is off'}
          </p>

          {phoneRuns > 0 &&
            (phoneDebug.length > 0 ? (
              <ul className="ham-dets">
                {phoneDebug.map((d, i) => (
                  <li key={d.label + i}>
                    <span className="ham-dets__label" style={{ color: d.isPhone ? '#fb923c' : undefined }}>
                      {d.label}
                    </span>
                    <span className="ham-dets__score">{Math.round(d.score * 100)}%</span>
                    <span className="ham-dets__flags">
                      {d.isPhone ? 'phone' : '—'} ·{' '}
                      {d.score >= config.phoneMinScore ? 'over threshold' : 'below threshold'} ·{' '}
                      {d.overlapsHand ? 'on a hand' : 'not on a hand'}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="ham-card__warn">
                The last detection saw nothing at all (not even above 0.15). Try holding the phone
                closer, facing the camera, in brighter light.
              </p>
            ))}

          <label className="ham-slider">
            <span>Score threshold<em>{config.phoneMinScore.toFixed(2)}</em></span>
            <input type="range" min={0.1} max={0.8} step={0.05} value={config.phoneMinScore}
                   onChange={(e) => patch({ phoneMinScore: Number(e.target.value) })} />
          </label>
          <label className="ham-switch">
            <input type="checkbox" checked={config.phoneRequireHeld}
                   onChange={(e) => patch({ phoneRequireHeld: e.target.checked })} />
            Require it in hand
          </label>

          <p className="ham-card__note">
            Above are the <strong>raw results</strong> of the latest detection (the model's own
            cutoff is 0.15; the score threshold filters further). The three flags are: label is a
            phone, score clears the threshold, box overlaps a hand. Turning off "require it in
            hand" only asks whether a phone is in frame — handy for telling "nothing detected"
            apart from "detected but not counted as held".
          </p>
          <p className="ham-card__note">
            One detection every 0.4s, and only while a hand is visible — a single inference costs
            about 54ms, more than hand tracking itself, and running it every frame would halve the
            frame rate. The model is 4.6MB (COCO 80 classes; the phone label is confirmed to be
            "cell phone").
          </p>
        </section>
      )}

      <section className={`ham-card ham-cal ham-cal--${result?.quality ?? 'none'}`}>
        <header className="ham-card__head">
          <span>Threshold calibration</span>
          <button type="button" className="ham-btn ham-btn--small" onClick={onCalibrate}
                  disabled={!running || calibrating}>
            {calibrating ? 'running…' : result ? 'Recalibrate' : 'Calibrate'}
          </button>
        </header>
        {!calibrated && (
          <p className="ham-card__warn">
            The current metric ({decomposed ? 'decomposed motion' : 'displacement percentile'}) has
            not been calibrated, so the badge only says "Calibrate first" and withholds a verdict.
            The default thresholds are a fallback — on real hardware the still noise floor can sit
            above them, which would report "moving" forever.
          </p>
        )}
        {result ? (
          <>
            {result.channels.map((c) => (
              <dl className="ham-stats" key={c.name}>
                <div><dt>{c.label} noise</dt><dd>{c.noise.toFixed(2)}</dd></div>
                <div><dt>working</dt><dd>{c.work.toFixed(2)}</dd></div>
                <div><dt>threshold</dt><dd>{c.threshold.toFixed(2)}</dd></div>
              </dl>
            ))}
            <p className="ham-card__note">{result.message}</p>
            {stale && (
              <p className="ham-card__warn">
                Metric settings changed since calibration (it ran with
                {result.metric === 'decomposed' ? ' decomposed motion' : ` percentile p${Math.round(result.percentile * 100)}`}
                ), so the noise floor moved too — worth recalibrating.
              </p>
            )}
          </>
        ) : (
          <p className="ham-card__note">
            Twelve seconds, two steps: hold still, then work normally. The program measures your
            camera's noise floor and your working level, and puts the threshold in between. The
            defaults were estimated from synthetic data; only calibration makes them right.
            {decomposed && ' In decomposed mode each of the two channels gets its own threshold.'}
          </p>
        )}
      </section>

      <HistoryCard
        records={records}
        onNote={onNote}
        onExport={onExport}
        onClear={onClearHistory}
      />

      <section className="ham-card">
        <header className="ham-card__head">
          <span>{decomposed ? 'Activation' : 'Motion strength'}</span>
          <strong style={{ color: status.color }}>{motion.toFixed(2)}</strong>
        </header>
        <div className="ham-bar">
          <div className="ham-bar__fill" style={{ width: pct(motionFill), background: status.color }} />
          <div className="ham-bar__tick" style={{ left: '33.3%' }} />
        </div>
        <p className="ham-card__note">
          {decomposed
            ? 'This number is just the larger of the two normalized channels, so you can see how close you are to firing (the line is 1.00). The actual decision compares each channel to its own threshold and fires if either is over — merging them into one scalar lets the noisier channel hold the other back.'
            : `Palm widths per second. The line is the threshold ${config.threshold.toFixed(2)}.`}
          {' '}Entering needs x{(1 + HYSTERESIS).toFixed(2)} and leaving only x{(1 - HYSTERESIS).toFixed(2)},
          so it will not flap at the line.
        </p>
        <Sparkline history={history} threshold={threshold} color={status.color} />
      </section>

      {decomposed && (
        <section className="ham-card">
          <header className="ham-card__head">
            <span>Motion breakdown</span>
            <strong style={{ color: status.color }}>
              {translation >= articulation ? 'whole hand' : 'fingers'}
            </strong>
          </header>
          <dl className="ham-stats">
            <div>
              <dt>Hand travel</dt>
              <dd>{translation.toFixed(2)}</dd>
            </div>
            <div>
              <dt>Finger motion</dt>
              <dd>{articulation.toFixed(2)}</dd>
            </div>
            <div>
              <dt>Thumb share</dt>
              <dd>{pct(thumbShare)}</dd>
            </div>
          </dl>
          <p className="ham-card__note">
            A rigid transform is fitted from the 6 palm landmarks: centroid displacement is hand
            travel (which also absorbs camera shake), and the residual after removing that
            transform is finger motion. A high thumb share with low hand travel looks like phone
            scrolling — but that rule has not been validated in the real world, so this only shows
            numbers and draws no conclusion.
          </p>
        </section>
      )}

      <section className="ham-card">
        <header className="ham-card__head">
          <span>Active share · half-life {config.halfLifeSec}s</span>
          <strong style={{ color: status.color }}>{pct(focusRatio)}</strong>
        </header>
        <div className="ham-bar">
          <div className="ham-bar__fill" style={{ width: pct(focusRatio), background: status.color }} />
        </div>
        <p className="ham-card__note">
          &ge;50% working · 20–50% on and off · &lt;20% hand idle. Only the time a hand was visible
          counts ({pct(absentShare)} of recent time had none); "no hand" is decided immediately and
          does not wait for this share.
        </p>
      </section>

      <section className="ham-card">
        <header className="ham-card__head">
          <span>This session</span>
          <strong>{formatDuration(elapsed)}</strong>
        </header>
        <dl className="ham-stats">
          <div><dt>Moving</dt><dd>{formatDuration(totals.active)}</dd></div>
          <div><dt>Still</dt><dd>{formatDuration(totals.still)}</dd></div>
          <div><dt>No hand</dt><dd>{formatDuration(totals.absent)}</dd></div>
        </dl>
        <p className="ham-card__note">
          {seen > 1
            ? `Across the whole session, ${pct(totals.active / seen)} of hand-visible time was moving · right now ${LIVE_TEXT[state]}`
            : 'Put your hand in frame to start counting'}
        </p>
        {trackingGlitches > 0 && (
          <p className="ham-card__warn">
            {trackingGlitches} frame{trackingGlitches === 1 ? '' : 's'} discarded: hand tracking
            broke up. Hands are matched to the previous frame by proximity, and a match that
            implies an impossible speed is thrown away rather than reported as motion. A number
            that keeps climbing means the two hands are too close or too occluded to track
            apart — move them apart or turn the camera.
          </p>
        )}
      </section>

      <section className="ham-card">
        <header className="ham-card__head"><span>Settings</span></header>
        {decomposed ? (
          <>
            <label className="ham-slider">
              <span>Hand travel threshold<em>{config.thrTranslation.toFixed(2)}</em></span>
              <input type="range" min={0.05} max={1.5} step={0.05} value={config.thrTranslation}
                     onChange={(e) => patch({ thrTranslation: Number(e.target.value) })} />
            </label>
            <label className="ham-slider">
              <span>Finger motion threshold<em>{config.thrArticulation.toFixed(2)}</em></span>
              <input type="range" min={0.05} max={1.5} step={0.01} value={config.thrArticulation}
                     onChange={(e) => patch({ thrArticulation: Number(e.target.value) })} />
            </label>
          </>
        ) : (
          <>
            <label className="ham-slider">
              <span>Motion threshold<em>{config.threshold.toFixed(2)}</em></span>
              <input type="range" min={0.05} max={2} step={0.05} value={config.threshold}
                     onChange={(e) => patch({ threshold: Number(e.target.value) })} />
            </label>
            <label className="ham-slider">
              <span>Motion percentile<em>p{Math.round(config.percentile * 100)}</em></span>
              <input type="range" min={0.5} max={0.95} step={0.05} value={config.percentile}
                     onChange={(e) => patch({ percentile: Number(e.target.value) })} />
            </label>
          </>
        )}
        <label className="ham-slider">
          <span>Threshold position · lower = more sensitive<em>{config.thresholdFactor.toFixed(2)}</em></span>
          <input type="range" min={0.05} max={0.8} step={0.05} value={config.thresholdFactor}
                 onChange={(e) => setThresholdFactor(Number(e.target.value))} />
        </label>
        <p className="ham-card__note">
          Measured ceilings: writing Chinese <strong>&le; 0.35</strong> (long pauses between
          strokes, any higher and it stops tracking), writing English <strong>&le; 0.5</strong>.
          The default 0.4 targets the English case; drag to 0.35 to cover Chinese.
        </p>
        {applied ? (
          <p className={clamped ? 'ham-card__warn' : 'ham-card__note'}>
            {clamped
              ? 'The threshold is already pinned to the top of the still noise floor; lowering it further would just report a motionless hand as moving.'
              : `Based on the "${applied.note || 'latest calibration'}" run, this position means ` +
                `${plan.map((p) => p.would.toFixed(2)).join(' / ')}` +
                (drifted
                  ? `; currently in effect: ${plan.map((p) => p.active.toFixed(2)).join(' / ')} — nudge the slider to apply.`
                  : ', already in effect.')}
          </p>
        ) : (
          <p className="ham-card__note">After a calibration this slider moves the line between the noise floor and the working level.</p>
        )}
        <label className="ham-slider">
          <span>Response half-life<em>{config.halfLifeSec}s</em></span>
          <input type="range" min={0.5} max={10} step={0.5} value={config.halfLifeSec}
                 onChange={(e) => patch({ halfLifeSec: Number(e.target.value) })} />
        </label>
        <label className="ham-slider">
          <span>Smoothing factor<em>{config.smooth.toFixed(2)}</em></span>
          <input type="range" min={0} max={0.95} step={0.05} value={config.smooth}
                 onChange={(e) => patch({ smooth: Number(e.target.value) })} />
        </label>
        <label className="ham-slider">
          <span>Min dwell<em>{config.minDwell.toFixed(1)}s</em></span>
          <input type="range" min={0} max={2} step={0.1} value={config.minDwell}
                 onChange={(e) => patch({ minDwell: Number(e.target.value) })} />
        </label>
        <label className="ham-slider">
          <span>Dropout grace<em>{config.absentGrace.toFixed(1)}s</em></span>
          <input type="range" min={0.1} max={2} step={0.1} value={config.absentGrace}
                 onChange={(e) => patch({ absentGrace: Number(e.target.value) })} />
        </label>
        <p className="ham-card__note">
          A shorter half-life reacts faster. Dropout grace only bridges missed detections — set it
          large and "no hand" turns sluggish. Recalibrate after changing anything threshold related.
        </p>
      </section>
    </aside>
  );
}
