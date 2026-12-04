// Сигналы во время пути: вибрация (Android), короткий звук там, где вибрации
// нет (iPhone в Safari её не поддерживает), и «не гасить экран».

export function createAlerts() {
  let ctx = null;
  let lock = null;
  let wantAwake = false;

  function beep(times) {
    if (!ctx) return;
    const t0 = ctx.currentTime;
    for (let i = 0; i < times; i++) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = 880;
      gain.gain.setValueAtTime(0.0001, t0 + i * 0.25);
      gain.gain.exponentialRampToValueAtTime(0.25, t0 + i * 0.25 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + i * 0.25 + 0.18);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t0 + i * 0.25);
      osc.stop(t0 + i * 0.25 + 0.2);
    }
  }

  function signal(pattern, beeps) {
    if (typeof navigator.vibrate === 'function' && navigator.vibrate(pattern)) return;
    beep(beeps);
  }

  async function requestLock() {
    try {
      if (wantAwake && 'wakeLock' in navigator && !lock) {
        lock = await navigator.wakeLock.request('screen');
        lock.addEventListener('release', () => (lock = null));
      }
    } catch {
      /* экран может гаснуть — не критично */
    }
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') requestLock();
  });

  return {
    // Вызывать из обработчика касания: браузеры разрешают звук только после жеста.
    unlock() {
      try {
        ctx = ctx || new (window.AudioContext || window.webkitAudioContext)();
        ctx.resume();
      } catch {
        ctx = null;
      }
    },
    async keepAwake(on) {
      wantAwake = on;
      if (on) await requestLock();
      else if (lock) {
        await lock.release().catch(() => {});
        lock = null;
      }
    },
    turn: () => signal([150, 80, 150], 2),
    arrive: () => signal([500], 3),
  };
}
