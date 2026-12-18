// Компас телефона: куда смотрит верх телефона (0 — север, по часовой).
// iPhone даёт webkitCompassHeading и один раз спрашивает разрешение (только после нажатия кнопки).
// Android — событие deviceorientationabsolute, где alpha считается против часовой.

// Событие ориентации → курс в градусах или null. screenAngle — поворот экрана (0/90/180/270).
export function headingFromEvent(e, screenAngle = 0) {
  let h = null;
  if (typeof e.webkitCompassHeading === 'number' && !Number.isNaN(e.webkitCompassHeading)) h = e.webkitCompassHeading;
  else if (e.absolute && typeof e.alpha === 'number') h = 360 - e.alpha;
  if (h == null) return null;
  return (((h + screenAngle) % 360) + 360) % 360;
}

// Сглаживание по кругу: 359° и 1° — соседи, а не противоположности.
export function smoothAngle(prev, next, k = 0.3) {
  if (prev == null) return next;
  const d = ((next - prev + 540) % 360) - 180;
  return (((prev + d * k) % 360) + 360) % 360;
}

// Какой курс показывать: на ходу — по GPS (он точнее), стоя или медленно — по компасу.
export function pickHeading({ gpsHeading, gpsAt, speed, compass, now = Date.now() }) {
  const gpsFresh = gpsHeading != null && gpsAt != null && now - gpsAt < 20000 && speed >= 0.6;
  if (gpsFresh) return gpsHeading;
  return compass ?? gpsHeading ?? null;
}

// Запуск. Вызывать из обработчика нажатия (иначе iPhone не покажет запрос).
// → Promise<'ok' | 'denied' | 'unsupported'>
export async function startCompass(onHeading) {
  if (typeof window === 'undefined' || !('DeviceOrientationEvent' in window)) return 'unsupported';
  const DOE = window.DeviceOrientationEvent;
  if (typeof DOE.requestPermission === 'function') {
    try {
      if ((await DOE.requestPermission()) !== 'granted') return 'denied';
    } catch {
      return 'denied';
    }
  }
  let smooth = null;
  const handler = (e) => {
    const angle = screen.orientation?.angle ?? window.orientation ?? 0;
    const h = headingFromEvent(e, angle);
    if (h == null) return;
    smooth = smoothAngle(smooth, h);
    onHeading(smooth);
  };
  if ('ondeviceorientationabsolute' in window) window.addEventListener('deviceorientationabsolute', handler);
  else window.addEventListener('deviceorientation', handler);
  return 'ok';
}
