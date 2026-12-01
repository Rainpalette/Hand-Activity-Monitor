import type { RefObject } from 'react';
import type { CalibrationState } from '../lib/calibration';
import { PHASE_PROMPT } from '../lib/calibration';
import type { HandState } from '../lib/activity';
import type { Phase, Snapshot } from '../hooks/useHandActivity';

/** Wording for the immediate state, kept distinct from the badge's windowed verdict. */
const LIVE_TEXT: Record<HandState, string> = {
  active: 'moving',
  still: 'still',
  absent: 'no hand',
};

interface Props {
  videoRef: RefObject<HTMLVideoElement | null>;
  canvasRef: RefObject<HTMLCanvasElement | null>;
  phase: Phase;
  snapshot: Snapshot;
  calibration: CalibrationState;
  /** Whether the current metric has been calibrated; drives the call to action below. */
  calibrated: boolean;
  /** Front camera: mirror the view. Rear camera: do not — it points away from you. */
  mirrored: boolean;
  error: string | null;
  onStart: () => void;
  onCalibrate: () => void;
  onCancelCalibration: () => void;
}

export function CameraStage({
  videoRef, canvasRef, phase, snapshot, calibration, calibrated, mirrored, error,
  onStart, onCalibrate, onCancelCalibration,
}: Props) {
  const mediaClass = `ham-stage__media${mirrored ? ' ham-stage__media--mirror' : ''}`;
  const { status, hands, fps, motion, state } = snapshot;
  const running = phase === 'running';
  const calibrating = calibration.phase === 'idle' || calibration.phase === 'work';
  // Narrowed inside the ternary so TS can see phase is 'idle' | 'work'
  const prompt =
    calibration.phase === 'idle' || calibration.phase === 'work'
      ? PHASE_PROMPT[calibration.phase]
      : null;

  return (
    <div className="ham-stage">
      <video ref={videoRef} className={mediaClass} playsInline muted />
      <canvas ref={canvasRef} className={`${mediaClass} ham-stage__canvas`} />

      {running && !calibrating && (
        <div className="ham-stage__badge" style={{ borderColor: status.color }}>
          <span className="ham-stage__dot" style={{ background: status.color }} />
          <div>
            <strong style={{ color: status.color }}>{status.label}</strong>
            <small>{status.hint}</small>
            <small className="ham-stage__live">right now · {LIVE_TEXT[state]}</small>
          </div>
        </div>
      )}

      {running && !calibrating && !calibrated && (
        <div className="ham-stage__cta">
          <div>
            <strong>One more step: calibrate</strong>
            <small>
              Thresholds depend on your camera and lighting, so no verdict is shown until this
              runs. It takes 12 seconds: hold still, then work normally.
            </small>
          </div>
          <button type="button" className="ham-btn ham-btn--primary" onClick={onCalibrate}>
            Calibrate
          </button>
        </div>
      )}

      {running && (
        <div className="ham-stage__meta">
          {hands} hand{hands === 1 ? '' : 's'} · {fps.toFixed(0)} FPS
        </div>
      )}

      {calibrating && prompt && (
        <div className="ham-stage__cal">
          <span className="ham-stage__calStep">
            Calibration · step {calibration.phase === 'idle' ? 1 : 2} of 2
          </span>
          <p className="ham-stage__calTitle">{prompt.title}</p>
          <p className="ham-stage__calHint">{prompt.hint}</p>
          <div className="ham-stage__calCount">
            {calibration.waiting ? '—' : Math.ceil(calibration.remain)}
          </div>
          <p className="ham-stage__calLive">
            current reading <strong>{motion.toFixed(2)}</strong>
          </p>
          {calibration.waiting && (
            <p className="ham-stage__calWarn">No hand in frame — countdown paused</p>
          )}
          <button type="button" className="ham-btn" onClick={onCancelCalibration}>
            Cancel
          </button>
        </div>
      )}

      {!running && (
        <div className="ham-stage__cover">
          {phase === 'loading' ? (
            <p className="ham-stage__loading">Opening the camera and loading the model…</p>
          ) : (
            <>
              <p className="ham-stage__title">Hand Activity Monitor</p>
              <p className="ham-stage__sub">
                Everything runs locally in your browser. Nothing is uploaded anywhere.
              </p>
              <button type="button" className="ham-btn ham-btn--primary" onClick={onStart}>
                {phase === 'error' ? 'Retry' : 'Start camera'}
              </button>
              {error && <p className="ham-stage__error">{error}</p>}
            </>
          )}
        </div>
      )}
    </div>
  );
}
