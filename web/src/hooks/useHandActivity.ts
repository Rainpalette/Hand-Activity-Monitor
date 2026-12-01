import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { HandLandmarker } from '@mediapipe/tasks-vision';
import {
  ActivityTracker,
  MotionMeter,
  STATUS,

  StateGate,
  activationThreshold,
  decideMoving,
  decideMovingDecomposed,
  defaultConfig,
  focusRatio,
  judge,
} from '../lib/activity';
import type { ActivityConfig, HandState, Status, TrackedHand } from '../lib/activity';
import { HandLandmarkFilter, defaultOneEuro } from '../lib/oneEuro';
import {
  PHASE_SECONDS,
  SETTLE_SECONDS,
  computeCalibration,
  idleCalibration,
  thresholdFrom,
} from '../lib/calibration';
import type {
  CalibrationPhase,
  CalibrationState,
  ChannelName,
  ChannelSamples,
} from '../lib/calibration';
import {
  appendRecord,
  clearRecords,
  downloadText,
  loadPrefs,
  loadRecords,
  makeRecord,
  savePrefs,
  setNote,
  stamp,
  toCsv,
  toJson,
} from '../lib/history';
import type { CalibrationRecord, Prefs } from '../lib/history';
import { drawBox, drawHands } from '../lib/draw';
import {
  PHONE_INTERVAL_MS,
  PhoneDetectorClient,
  PhoneTracker,
  isHeld,
  isPhoneLabel,
} from '../lib/phone';
import type { PhoneSighting } from '../lib/phone';

/** Raw results of the latest object detection, for debugging "why wasn't it detected". */
export interface PhoneDebugEntry {
  label: string;
  score: number;
  /** The label is a phone. */
  isPhone: boolean;
  /** Overlaps a hand (computed for every label, so you can tell whether the held rule is the blocker). */
  overlapsHand: boolean;
}
import { createHandLandmarker } from '../lib/landmarker';

export type Phase = 'idle' | 'loading' | 'running' | 'error';

export interface Snapshot {
  /** Strength the decision uses: palm widths/sec in percentile mode, activation (1 = threshold) in decomposed mode. */
  motion: number;
  status: Status;
  /** This frame's immediate state — a different time scale from the badge's windowed verdict. */
  state: HandState;
  /** Share of the hand-visible time spent moving; this is what the verdict uses. */
  focusRatio: number;
  activeShare: number;
  absentShare: number;
  /** The two channel readings for decomposed mode (palm widths/sec) plus the thumb share. */
  translation: number;
  articulation: number;
  thumbShare: number;
  totals: Record<HandState, number>;
  elapsed: number;
  fps: number;
  hands: number;
  /** Holding a phone (after temporal confirmation). */
  phoneHeld: boolean;
  phoneScore: number;
  /** Raw results of the latest detection (all labels, sorted by score). */
  phoneDebug: PhoneDebugEntry[];
  /** How many object detections have run — 0 means the detection loop never fired. */
  phoneRuns: number;
  /** Frames dropped because hand tracking broke up (hands too close, heavy occlusion). */
  trackingGlitches: number;
  /** Motion-strength history, sampled at ~10Hz, for the sparkline. */
  history: number[];
}

const emptySnapshot: Snapshot = {
  motion: 0,
  status: STATUS.warmup,
  state: 'still',
  focusRatio: 0,
  activeShare: 0,
  absentShare: 0,
  translation: 0,
  articulation: 0,
  thumbShare: 0,
  totals: { active: 0, still: 0, absent: 0 },
  elapsed: 0,
  fps: 0,
  hands: 0,
  phoneHeld: false,
  phoneScore: 0,
  phoneDebug: [],
  phoneRuns: 0,
  trackingGlitches: 0,
  history: [],
};

interface CalBuckets {
  motion: number[];
  translation: number[];
  articulation: number[];
}

interface CalRuntime {
  phase: CalibrationPhase;
  remain: number;
  elapsed: number;
  idle: CalBuckets;
  work: CalBuckets;
  waiting: boolean;
}

const emptyBuckets = (): CalBuckets => ({ motion: [], translation: [], articulation: [] });

const freshCal = (phase: CalibrationPhase): CalRuntime => ({
  phase,
  remain: phase === 'off' ? 0 : PHASE_SECONDS,
  elapsed: 0,
  idle: emptyBuckets(),
  work: emptyBuckets(),
  waiting: false,
});

const HISTORY_LEN = 150;
const EMIT_INTERVAL = 0.1; // panel numbers refresh at 10Hz; the skeleton stays per-frame

function describeError(err: unknown): string {
  if (err instanceof DOMException) {
    if (err.name === 'NotAllowedError') return 'Camera permission denied. Allow it in the browser and try again.';
    if (err.name === 'NotFoundError') return 'No camera device found.';
    if (err.name === 'NotReadableError') return 'The camera is in use by another application.';
  }
  return err instanceof Error ? err.message : String(err);
}

export function useHandActivity() {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const [phase, setPhase] = useState<Phase>('idle');
  const [error, setError] = useState<string | null>(null);
  // Settings and "has it been calibrated" persist together: falling back to the default
  // thresholds after a reload would hand out wrong verdicts
  const [prefs, setPrefs] = useState<Prefs>(() => loadPrefs(defaultConfig));
  const config = prefs.config;
  const calibratedMetric = prefs.calibratedMetric;
  const calibrated = calibratedMetric === config.metric;
  const setConfig = useCallback(
    (next: ActivityConfig | ((current: ActivityConfig) => ActivityConfig)) => {
      setPrefs((p) => ({
        ...p,
        config: typeof next === 'function' ? next(p.config) : next,
      }));
    },
    [],
  );
  useEffect(() => {
    savePrefs(prefs);
  }, [prefs]);
  const [showSkeleton, setShowSkeleton] = useState(true);
  const [snapshot, setSnapshot] = useState<Snapshot>(emptySnapshot);
  const [calibration, setCalibration] = useState<CalibrationState>(idleCalibration);
  const [detectorLoaded, setDetectorLoaded] = useState(false);
  const [phoneError, setPhoneError] = useState<string | null>(null);
  // Derived during render: false as soon as the switch is off, no setState in an effect
  const phoneReady = config.detectPhone && detectorLoaded;
  const [records, setRecords] = useState<CalibrationRecord[]>(() => loadRecords());

  // The per-frame loop reads refs, so it always sees the latest settings without being rebuilt
  const configRef = useRef(config);
  const skeletonRef = useRef(showSkeleton);
  const calibratedRef = useRef(calibrated);
  useEffect(() => {
    configRef.current = config;
  }, [config]);
  useEffect(() => {
    calibratedRef.current = calibrated;
  }, [calibrated]);
  useEffect(() => {
    skeletonRef.current = showSkeleton;
  }, [showSkeleton]);

  const meterRef = useRef(
    new MotionMeter(defaultConfig.smooth, defaultConfig.percentile, defaultConfig.metric),
  );
  const filterRef = useRef(new HandLandmarkFilter());
  const gateRef = useRef(new StateGate(0));
  const trackerRef = useRef<ActivityTracker | null>(null);
  const landmarkerRef = useRef<HandLandmarker | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const calRef = useRef<CalRuntime>(freshCal('off'));
  const rafRef = useRef(0);
  const handsRef = useRef<TrackedHand[]>([]);
  const historyRef = useRef<number[]>([]);
  const lastVideoTimeRef = useRef(-1);
  const prevTsRef = useRef(0);
  const lastSeenRef = useRef(0);
  const lastEmitRef = useRef(0);
  const fpsRef = useRef(0);
  const phoneClientRef = useRef<PhoneDetectorClient | null>(null);
  const phoneTrackerRef = useRef(new PhoneTracker());
  const phoneDebugRef = useRef<PhoneDebugEntry[]>([]);
  const phoneRunsRef = useRef(0);
  const lastPhoneRef = useRef(0);

  /**
   * Phone detection runs in a worker (CPU inference is ~258ms and would stall hand tracking
   * on the main thread). The 4.6MB model downloads only once the switch is on; turning it off
   * terminates the worker entirely.
   */
  const ensurePhoneDetector = useCallback(() => {
    if (phoneClientRef.current) return;
    const client = new PhoneDetectorClient();
    client.onStatus = () => {
      setDetectorLoaded(client.ready);
      setPhoneError(client.error);
    };
    // Results arrive asynchronously; update the tracker when they land
    client.onResult = (detections) => {
      const cfg = configRef.current;
      const hands = handsRef.current;
      phoneRunsRef.current += 1;

      let best: PhoneSighting | null = null;
      phoneDebugRef.current = detections.slice(0, 5).map((d) => {
        const overlapsHand = hands.some((h) => isHeld(d.box, h.points));
        const phone = isPhoneLabel(d.label);
        const accepted =
          phone && d.score >= cfg.phoneMinScore && (!cfg.phoneRequireHeld || overlapsHand);
        if (accepted && (!best || d.score > best.score)) best = d;
        return { label: d.label, score: d.score, isPhone: phone, overlapsHand };
      });
      phoneTrackerRef.current.update(best, performance.now() / 1000);
    };
    client.start(import.meta.env.BASE_URL);
    phoneClientRef.current = client;
  }, []);

  const teardown = useCallback(() => {
    cancelAnimationFrame(rafRef.current);
    rafRef.current = 0;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    const video = videoRef.current;
    if (video) video.srcObject = null;
    handsRef.current = [];
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (canvas && ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
  }, []);

  const cancelCalibration = useCallback(() => {
    calRef.current = freshCal('off');
    setCalibration(idleCalibration);
  }, []);

  const startCalibration = useCallback(() => {
    calRef.current = freshCal('idle');
    setCalibration({ phase: 'idle', remain: PHASE_SECONDS, waiting: false, result: null });
  }, []);

  const stop = useCallback(() => {
    teardown();
    const p = calRef.current.phase;
    if (p === 'idle' || p === 'work') cancelCalibration();
    setPhase('idle');
  }, [cancelCalibration, teardown]);

  const reset = useCallback(() => {
    const now = performance.now() / 1000;
    meterRef.current.reset();
    filterRef.current.reset();
    gateRef.current.reset(now);
    trackerRef.current?.reset(now);
    historyRef.current = [];
    lastSeenRef.current = now;
    setSnapshot({ ...emptySnapshot });
  }, []);

  const start = useCallback(async () => {
    if (phase === 'loading' || phase === 'running') return;
    setPhase('loading');
    setError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          width: { ideal: 960 },
          height: { ideal: 540 },
          facingMode: configRef.current.facing,
        },
        audio: false,
      });
      streamRef.current = stream;

      const video = videoRef.current;
      if (!video) throw new Error('the video element is not mounted yet');
      video.srcObject = stream;
      await video.play();

      if (!landmarkerRef.current) {
        landmarkerRef.current = await createHandLandmarker(2);
      }

      const now = performance.now() / 1000;
      trackerRef.current = new ActivityTracker(configRef.current.halfLifeSec, now);
      meterRef.current.reset();
      filterRef.current.reset();
      gateRef.current.reset(now);
      phoneTrackerRef.current.reset();
      phoneDebugRef.current = [];
      phoneRunsRef.current = 0;
      lastPhoneRef.current = 0;
      historyRef.current = [];
      handsRef.current = [];
      lastVideoTimeRef.current = -1;
      prevTsRef.current = now;
      lastSeenRef.current = now;
      lastEmitRef.current = 0;
      fpsRef.current = 0;
      setSnapshot({ ...emptySnapshot });
      setPhase('running');
      if (configRef.current.detectPhone) ensurePhoneDetector();

      const step = () => {
        const v = videoRef.current;
        const landmarker = landmarkerRef.current;
        const tracker = trackerRef.current;
        if (!v || !landmarker || !tracker) return;

        const cfg = configRef.current;
        const meter = meterRef.current;
        const nowMs = performance.now();
        const t = nowMs / 1000;
        const dt = Math.min(Math.max(t - prevTsRef.current, 1e-3), 0.5);
        prevTsRef.current = t;
        fpsRef.current = fpsRef.current ? fpsRef.current * 0.9 + 0.1 / dt : 1 / dt;

        // Only run inference when the camera produced a new frame
        if (v.readyState >= 2 && v.currentTime !== lastVideoTimeRef.current) {
          lastVideoTimeRef.current = v.currentTime;
          const w = v.videoWidth;
          const h = v.videoHeight;
          const result = landmarker.detectForVideo(v, nowMs);
          const filter = filterRef.current;

          handsRef.current = result.landmarks.map((lm, i) => {
            const label = result.handedness[i]?.[0]?.categoryName ?? `hand${i}`;
            // Filter in normalized coordinates (resolution independent), then convert to pixels
            const normalized = lm.map((p) => ({ x: p.x, y: p.y }));
            const smoothed = cfg.filter
              ? filter.apply(label, normalized, t, defaultOneEuro)
              : normalized;
            return { label, points: smoothed.map((p) => ({ x: p.x * w, y: p.y * h })) };
          });
          filter.prune(t);

          meter.setSmooth(cfg.smooth);
          meter.setPercentile(cfg.percentile);
          meter.setMetric(cfg.metric);
          meter.setThresholds(cfg.thrTranslation, cfg.thrArticulation);
          meter.update(handsRef.current, t);
        }

        const hands = handsRef.current;

        // Phone detection: fire and forget (the worker computes), and only when a hand is visible
        const phoneTracker = phoneTrackerRef.current;
        const phoneClient = phoneClientRef.current;
        if (cfg.detectPhone && phoneClient) {
          if (nowMs - lastPhoneRef.current >= PHONE_INTERVAL_MS) {
            lastPhoneRef.current = nowMs;
            // With "require in hand" off, run even without a detected hand — the phone often
            // hides the hand, and gating on "hand first" would make the debug mode useless
            if (hands.length > 0 || !cfg.phoneRequireHeld) {
              phoneClient.request(v, nowMs); // skipped automatically if the last frame is still running
            } else {
              phoneTracker.update(null, t); // in-hand required and no hand: cannot be holding one
            }
          }
        } else if (phoneTracker.held) {
          phoneTracker.reset();
        }
        const phoneHeld = cfg.detectPhone && phoneTracker.held;
        const motion = meter.value;

        // Calibration: the countdown only advances while a hand is visible
        const cal = calRef.current;
        if (cal.phase === 'idle' || cal.phase === 'work') {
          if (hands.length > 0) {
            cal.waiting = false;
            cal.remain -= dt;
            cal.elapsed += dt;
            if (cal.elapsed > SETTLE_SECONDS) {
              const bucket = cal.phase === 'idle' ? cal.idle : cal.work;
              bucket.motion.push(motion);
              bucket.translation.push(meter.translation);
              bucket.articulation.push(meter.articulation);
            }
            if (cal.remain <= 0) {
              if (cal.phase === 'idle') {
                cal.phase = 'work';
                cal.remain = PHASE_SECONDS;
                cal.elapsed = 0;
                setCalibration({
                  phase: 'work',
                  remain: PHASE_SECONDS,
                  waiting: false,
                  result: null,
                });
              } else {
                // The two channels have very different noise floors, so each gets its own threshold
                const channels: ChannelSamples[] =
                  cfg.metric === 'decomposed'
                    ? [
                        {
                          name: 'translation',
                          label: 'Hand travel',
                          idle: cal.idle.translation,
                          work: cal.work.translation,
                        },
                        {
                          name: 'articulation',
                          label: 'Finger motion',
                          idle: cal.idle.articulation,
                          work: cal.work.articulation,
                        },
                      ]
                    : [
                        {
                          name: 'motion',
                          label: 'Motion',
                          idle: cal.idle.motion,
                          work: cal.work.motion,
                        },
                      ];
                // Pass the frame rate along: a low-fps calibration should say so in its verdict
                const result = computeCalibration(
                  channels,
                  cfg.metric,
                  cfg.percentile,
                  fpsRef.current,
                  cfg.thresholdFactor,
                );
                cal.phase = result.quality === 'bad' ? 'failed' : 'done';
                if (result.quality !== 'bad') {
                  const pick = (n: ChannelName) =>
                    result.channels.find((c) => c.name === n)?.threshold;
                  // Write thresholds and the calibrated flag together, so they can never diverge
                  setPrefs((p) => ({
                    config: {
                      ...p.config,
                      threshold: pick('motion') ?? p.config.threshold,
                      thrTranslation: pick('translation') ?? p.config.thrTranslation,
                      thrArticulation: pick('articulation') ?? p.config.thrArticulation,
                    },
                    calibratedMetric: cfg.metric,
                  }));
                }
                // Archive failed calibrations too — "this environment can't separate" is data
                const record = makeRecord(result, {
                  halfLifeSec: cfg.halfLifeSec,
                  smooth: cfg.smooth,
                  absentGrace: cfg.absentGrace,
                  minDwell: cfg.minDwell,
                  filter: cfg.filter,
                  fps: fpsRef.current,
                  videoSize: `${v.videoWidth}x${v.videoHeight}`,
                  userAgent: navigator.userAgent,
                });
                setRecords((rs) => appendRecord(rs, record));

                tracker.reset(t); // calibration time should not count toward session stats
                gateRef.current.reset(t);
                historyRef.current = [];
                setCalibration({ phase: cal.phase, remain: 0, waiting: false, result });
              }
            }
          } else {
            cal.waiting = true;
          }
        }

        let desired: HandState;
        if (hands.length > 0) {
          lastSeenRef.current = t;
          const wasActive = gateRef.current.state === 'active';
          // Each channel against its own threshold, never merged into one scalar — see decideMovingDecomposed
          const moving =
            cfg.metric === 'decomposed'
              ? decideMovingDecomposed(meter.translation, meter.articulation, cfg, wasActive)
              : decideMoving(motion, activationThreshold(cfg), wasActive);
          desired = moving ? 'active' : 'still';
        } else if (t - lastSeenRef.current > cfg.absentGrace) {
          desired = 'absent';
        } else {
          desired = gateRef.current.state === 'absent' ? 'absent' : 'still';
        }
        const state = gateRef.current.update(desired, t, cfg.minDwell);

        tracker.setHalfLife(cfg.halfLifeSec);
        tracker.add(state, dt);

        const shares = tracker.shares();
        const elapsed = tracker.elapsed(t);
        const status = judge(shares, elapsed, state, {
          calibrated: calibratedRef.current,
          phoneHeld,
        });

        drawHands(canvasRef.current, v, hands, skeletonRef.current ? status.color : null);
        if (phoneHeld) {
          drawBox(canvasRef.current, phoneTracker.box, STATUS.phone.color, 'phone');
        }

        if (t - lastEmitRef.current >= EMIT_INTERVAL) {
          lastEmitRef.current = t;
          const history = historyRef.current;
          history.push(motion);
          if (history.length > HISTORY_LEN) history.shift();
          setSnapshot({
            motion,
            status,
            state,
            focusRatio: focusRatio(shares),
            activeShare: shares.active,
            absentShare: shares.absent,
            translation: meter.translation,
            articulation: meter.articulation,
            thumbShare: meter.thumbShare,
            totals: { ...tracker.totals },
            elapsed,
            fps: fpsRef.current,
            hands: hands.length,
            phoneHeld,
            phoneScore: phoneTracker.score,
            phoneDebug: phoneDebugRef.current,
            phoneRuns: phoneRunsRef.current,
            trackingGlitches: meter.glitches,
            history: [...history],
          });
          if (cal.phase === 'idle' || cal.phase === 'work') {
            setCalibration({
              phase: cal.phase,
              remain: Math.max(cal.remain, 0),
              waiting: cal.waiting,
              result: null,
            });
          }
        }

        rafRef.current = requestAnimationFrame(step);
      };

      rafRef.current = requestAnimationFrame(step);
    } catch (err) {
      teardown();
      setError(describeError(err));
      setPhase('error');
    }
  }, [ensurePhoneDetector, phase, teardown]);

  // Load the model when the switch goes on, release it when it goes off
  useEffect(() => {
    if (config.detectPhone) {
      if (phase === 'running') ensurePhoneDetector();
      return;
    }
    phoneClientRef.current?.close();
    phoneClientRef.current = null;
    phoneTrackerRef.current.reset();
  }, [config.detectPhone, ensurePhoneDetector, phase]);

/** The latest successful calibration for the current metric: thresholds are recomputed from it
   *  when sensitivity changes, so no recalibration is needed. */
  const appliedCalibration = useMemo(() => {
    for (let i = records.length - 1; i >= 0; i -= 1) {
      const r = records[i]!;
      if (r.quality !== 'bad' && r.metric === config.metric) return r;
    }
    return null;
  }, [records, config.metric]);

  /**
   * Move the threshold between the noise floor and the working level. Calibration measures the
   * environment; this number decides how to use that measurement, so recomputing from the last
   * calibration is enough — no need to calibrate again.
   */
  const setThresholdFactor = useCallback(
    (factor: number) => {
      setPrefs((p) => {
        const next = { ...p.config, thresholdFactor: factor };
        for (const c of appliedCalibration?.channels ?? []) {
          const thr = thresholdFrom(c, factor);
          if (c.name === 'motion') next.threshold = thr;
          if (c.name === 'translation') next.thrTranslation = thr;
          if (c.name === 'articulation') next.thrArticulation = thr;
        }
        return { ...p, config: next };
      });
    },
    [appliedCalibration],
  );

  /** Annotate the most recent calibration — you only know what you just tested afterwards. */
  const noteLatest = useCallback((note: string) => {
    setRecords((rs) => {
      const last = rs[rs.length - 1];
      return last ? setNote(rs, last.id, note) : rs;
    });
  }, []);

  const exportRecords = useCallback(
    (format: 'json' | 'csv') => {
      if (records.length === 0) return;
      const name = `hand-activity-calibrations-${stamp()}.${format}`;
      if (format === 'json') downloadText(name, 'application/json', toJson(records));
      else downloadText(name, 'text/csv', toCsv(records));
    },
    [records],
  );

  const clearHistory = useCallback(() => {
    setRecords(clearRecords());
  }, []);

  /**
   * Swap the camera without tearing the session down. The landmarker and the session stats
   * survive; only the per-hand tracking history is dropped, since the view just changed
   * completely and differencing across that would be meaningless.
   */
  useEffect(() => {
    if (phase !== 'running') return;
    const stream = streamRef.current;
    const track = stream?.getVideoTracks()[0];
    const current = track?.getSettings().facingMode;
    if (!track || current === config.facing) return;

    let cancelled = false;
    void (async () => {
      try {
        const next = await navigator.mediaDevices.getUserMedia({
          video: {
            width: { ideal: 960 },
            height: { ideal: 540 },
            facingMode: config.facing,
          },
          audio: false,
        });
        if (cancelled) {
          next.getTracks().forEach((t) => t.stop());
          return;
        }
        stream?.getTracks().forEach((t) => t.stop());
        streamRef.current = next;
        const video = videoRef.current;
        if (video) {
          video.srcObject = next;
          await video.play();
        }
        const now = performance.now() / 1000;
        meterRef.current.reset();
        filterRef.current.reset();
        gateRef.current.reset(now);
        lastVideoTimeRef.current = -1;
      } catch (err) {
        setError(describeError(err));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [config.facing, phase]);

  useEffect(
    () => () => {
      teardown();
      landmarkerRef.current?.close();
      landmarkerRef.current = null;
      phoneClientRef.current?.close();
      phoneClientRef.current = null;
    },
    [teardown],
  );

  return {
    videoRef,
    canvasRef,
    phase,
    error,
    snapshot,
    config,
    setConfig,
    showSkeleton,
    setShowSkeleton,
    calibration,
    startCalibration,
    cancelCalibration,
    calibrated,
    phoneReady,
    phoneError,
    appliedCalibration,
    setThresholdFactor,
    records,
    noteLatest,
    exportRecords,
    clearHistory,
    start,
    stop,
    reset,
  };
}
