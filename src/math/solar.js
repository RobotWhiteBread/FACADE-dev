// FACADE — sun position (NOAA solar calculator algorithm, ~0.01° accurate
// for 1800–2100). No network: given a date, latitude and longitude it returns
// where the sun actually is, so projected "afternoon light" matches the sky
// outside the window.

const rad = (d) => (d * Math.PI) / 180, deg = (r) => (r * 180) / Math.PI;

export function sunPosition(date, lat, lon) {
  const jd = date.getTime() / 86400000 + 2440587.5;
  const T = (jd - 2451545) / 36525;
  const L0 = (280.46646 + T * (36000.76983 + T * 0.0003032)) % 360;
  const M = 357.52911 + T * (35999.05029 - 0.0001537 * T);
  const e = 0.016708634 - T * (0.000042037 + 0.0000001267 * T);
  const C = Math.sin(rad(M)) * (1.914602 - T * (0.004817 + 0.000014 * T)) + Math.sin(rad(2 * M)) * (0.019993 - 0.000101 * T) + Math.sin(rad(3 * M)) * 0.000289;
  const trueLong = L0 + C;
  const omega = 125.04 - 1934.136 * T;
  const appLong = trueLong - 0.00569 - 0.00478 * Math.sin(rad(omega));
  const eps0 = 23 + (26 + (21.448 - T * (46.815 + T * (0.00059 - T * 0.001813))) / 60) / 60;
  const eps = eps0 + 0.00256 * Math.cos(rad(omega));
  const decl = deg(Math.asin(Math.sin(rad(eps)) * Math.sin(rad(appLong))));
  const y = Math.tan(rad(eps / 2)) ** 2;
  const eqTime = 4 * deg(y * Math.sin(2 * rad(L0)) - 2 * e * Math.sin(rad(M)) + 4 * e * y * Math.sin(rad(M)) * Math.cos(2 * rad(L0)) - 0.5 * y * y * Math.sin(4 * rad(L0)) - 1.25 * e * e * Math.sin(2 * rad(M)));
  const minutes = date.getUTCHours() * 60 + date.getUTCMinutes() + date.getUTCSeconds() / 60 + date.getUTCMilliseconds() / 60000;
  const tst = (((minutes + eqTime + 4 * lon) % 1440) + 1440) % 1440;
  const ha = tst / 4 < 0 ? tst / 4 + 180 : tst / 4 - 180;
  const cosZen = Math.sin(rad(lat)) * Math.sin(rad(decl)) + Math.cos(rad(lat)) * Math.cos(rad(decl)) * Math.cos(rad(ha));
  const zen = deg(Math.acos(Math.max(-1, Math.min(1, cosZen))));
  let elevation = 90 - zen;
  // atmospheric refraction (NOAA)
  let refr = 0;
  if (elevation <= 85) {
    const te = Math.tan(rad(elevation));
    if (elevation > 5) refr = 58.1 / te - 0.07 / te ** 3 + 0.000086 / te ** 5;
    else if (elevation > -0.575) refr = 1735 + elevation * (-518.2 + elevation * (103.4 + elevation * (-12.79 + elevation * 0.711)));
    else refr = -20.772 / te;
    refr /= 3600;
  }
  elevation += refr;
  const azDen = Math.cos(rad(lat)) * Math.sin(rad(zen));
  let az;
  if (Math.abs(azDen) < 1e-9) az = lat > 0 ? 180 : 0;
  else {
    const a = deg(Math.acos(Math.max(-1, Math.min(1, (Math.sin(rad(lat)) * Math.cos(rad(zen)) - Math.sin(rad(decl))) / azDen))));
    az = ha > 0 ? (a + 180) % 360 : (540 - a) % 360;
  }
  return { elevation, azimuth: az, declination: decl, equationOfTime: eqTime };
}

/**
 * Unit vector pointing *toward* the sun in FACADE world space (+Y up).
 * `northAngle` is the world-space heading of geographic north, measured
 * from −Z towards +X (degrees). With northAngle = 0, north is −Z (into the
 * wall the object stands against) and east is +X.
 */
export function sunDirection({ elevation, azimuth }, northAngle = 0) {
  const el = rad(elevation), az = rad(azimuth + northAngle);
  return [Math.cos(el) * Math.sin(az), Math.sin(el), -Math.cos(el) * Math.cos(az)];
}

/** Approximate correlated colour of direct sunlight vs elevation, linear RGB. */
export function sunColor(elevation) {
  const e = Math.max(-2, elevation);
  const t = Math.min(1, Math.max(0, (e + 2) / 30)); // 0 at horizon → 1 by 28°
  const warm = [1.0, 0.52, 0.22], noon = [1.0, 0.96, 0.9];
  const k = Math.min(1, Math.max(0, (e + 1) / 4)); // fades in through civil twilight
  return warm.map((w, i) => (w + (noon[i] - w) * t) * k);
}
