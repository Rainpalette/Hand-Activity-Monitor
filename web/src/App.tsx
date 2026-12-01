import { useEffect } from 'react';
import { CameraStage } from './components/CameraStage';
import { StatusPanel } from './components/StatusPanel';
import { useHandActivity } from './hooks/useHandActivity';
import './App.css';

export default function App() {
  const {
    videoRef, canvasRef, phase, error, snapshot,
    config, setConfig, showSkeleton, setShowSkeleton,
    calibration, startCalibration, cancelCalibration, calibrated, phoneReady, phoneError,
    appliedCalibration, setThresholdFactor,
    records, noteLatest, exportRecords, clearHistory,
    start, stop, reset,
  } = useHandActivity();

  // Shortcuts: r reset / h skeleton / c calibrate / space start-stop
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
      if (e.key === 'r') reset();
      else if (e.key === 'h') setShowSkeleton(!showSkeleton);
      else if (e.key === 'c' && phase === 'running') startCalibration();
      else if (e.key === ' ') {
        e.preventDefault();
        if (phase === 'running') stop();
        else void start();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [phase, reset, setShowSkeleton, showSkeleton, start, startCalibration, stop]);

  return (
    <div className="ham-app">
      <header className="ham-app__head">
        <h1>Hand Activity Monitor <span>MediaPipe hand tracking demo</span></h1>
        <p>
          MediaPipe tracks 21 hand landmarks; per-frame displacement decides whether the hand is
          moving, and the share of recent time spent moving decides whether someone looks busy.
        </p>
      </header>

      <main className="ham-app__main">
        <CameraStage
          videoRef={videoRef}
          canvasRef={canvasRef}
          phase={phase}
          snapshot={snapshot}
          calibration={calibration}
          calibrated={calibrated}
          mirrored={config.facing === 'user'}
          error={error}
          onStart={() => void start()}
          onCalibrate={startCalibration}
          onCancelCalibration={cancelCalibration}
        />
        <StatusPanel
          phase={phase}
          snapshot={snapshot}
          config={config}
          setConfig={setConfig}
          showSkeleton={showSkeleton}
          setShowSkeleton={setShowSkeleton}
          calibration={calibration}
          calibrated={calibrated}
          phoneReady={phoneReady}
          phoneError={phoneError}
          appliedCalibration={appliedCalibration}
          setThresholdFactor={setThresholdFactor}
          records={records}
          onNote={noteLatest}
          onExport={exportRecords}
          onClearHistory={clearHistory}
          onStart={() => void start()}
          onStop={stop}
          onReset={reset}
          onCalibrate={startCalibration}
        />
      </main>

      <footer className="ham-app__foot">
        <span>Shortcuts: space start/stop · c calibrate · r reset · h skeleton</span>
        <span>
          Phone detection closes the "scrolling also moves your hand" hole. What is left:
          small motions like writing Chinese characters, and the occasional dropped hand detection.
        </span>
      </footer>
    </div>
  );
}
